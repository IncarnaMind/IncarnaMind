import { DOMParser } from "linkedom";
import { afterEach, describe, expect, test, vi } from "vitest";
import type {
  Document,
  DocumentTextMatch,
  LibraryGroup,
  LibrarySnapshot,
} from "../../src/core/api";
import { FIRST_ROWS, NARROWING_FIRST_ROWS } from "../../src/renderer/src/libraryPage";

// React attaches input/change listeners only when `document` with `oninput` exists as React loads.
const initialDocument = new DOMParser().parseFromString(
  "<!DOCTYPE html><html><head></head><body></body></html>",
  "text/html",
);
Object.assign(initialDocument, { oninput: null });
vi.stubGlobal("document", initialDocument);
vi.stubGlobal("window", initialDocument.defaultView);
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { flushSync } = await import("react-dom");

function makeDoc(id: string, name: string): Document {
  return {
    id,
    name,
    title: null,
    kind: "md",
    status: "ready",
    fileStatus: "available",
    path: `/docs/${name}`,
    tags: [],
    size: 100,
    failure: null,
    web: null,
    keptByApp: true,
    createdAt: "2026-10-09T10:00:00.000Z",
    updatedAt: "2026-10-09T10:00:00.000Z",
  } as unknown as Document;
}

function makeFolder(id: string, name: string, parentId: string | null = null): LibraryGroup {
  return {
    id,
    name,
    description: "",
    parentId,
    countsOwnFiles: false,
    boundFolderId: null,
    keepInside: false,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  };
}

let activeSearchText: (query: string) => Promise<DocumentTextMatch[]> = async () => [];

async function mountLibrary(options: {
  documents: Document[];
  groups: LibraryGroup[];
  assignments: LibrarySnapshot["assignments"];
  searchText?: (query: string) => Promise<DocumentTextMatch[]>;
}) {
  activeSearchText = options.searchText ?? (async () => []);
  const document = new DOMParser().parseFromString(
    "<!DOCTYPE html><html><head></head><body></body></html>",
    "text/html",
  );
  Object.assign(document, { oninput: null });
  const bridge = new Proxy(
    {
      on: () => () => undefined,
      searchDocumentText: (query: string) => activeSearchText(query),
      listUnreadFiles: vi.fn(async () => []),
      listAgentsToAsk: vi.fn(async () => []),
      listTrash: vi.fn(async () => []),
    },
    {
      get: (target, prop) =>
        prop in target ? target[prop as keyof typeof target] : vi.fn(async () => []),
    },
  );
  const window = Object.assign(document.defaultView, {
    incarnamind: bridge,
    incarnamindFiles: {},
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
  const kept = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
  for (const [key, value] of Object.entries({
    document,
    window,
    localStorage,
    Element: window.Element,
    Node: window.Node,
    HTMLElement: window.HTMLElement,
    HTMLInputElement: window.HTMLInputElement,
    Event: window.Event,
    ResizeObserver: window.ResizeObserver,
    MutationObserver: window.MutationObserver,
    requestAnimationFrame: window.requestAnimationFrame,
    cancelAnimationFrame: window.cancelAnimationFrame,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    vi.stubGlobal(key, value);
  }

  const [
    { commands },
    { addDocumentCommands },
    { useComposer },
    { useAppStore },
    { useLibraryFolds },
    { useSelection },
    { LibraryPane },
  ] = await Promise.all([
    import("../../src/renderer/src/commands/registry"),
    import("../../src/renderer/src/commands/addDocuments"),
    import("../../src/renderer/src/composer"),
    import("../../src/renderer/src/store"),
    import("../../src/renderer/src/libraryFolds"),
    import("../../src/renderer/src/selection"),
    import("../../src/renderer/src/components/LibraryPane"),
  ]);
  for (const command of addDocumentCommands) {
    if (!commands.get(command.id)) commands.register(command);
  }

  useComposer.getState().askTaken();
  useLibraryFolds.setState({
    folded: new Set(),
    subOpen: new Set(),
    showingAll: new Set(),
    revealing: null,
  });
  useSelection.getState().clear();
  useAppStore.setState({
    documents: options.documents,
    library: {
      groups: options.groups,
      assignments: options.assignments,
      reviewCount: 0,
    } as unknown as LibrarySnapshot,
    tags: [],
    linkedFolders: [],
    tagFilter: [],
    libraryFilter: "all",
    minds: [],
    chatReadiness: {
      ready: true,
      providers: [{ id: "openai", kind: "openai", ready: true }],
    } as unknown as ReturnType<typeof useAppStore.getState>["chatReadiness"],
  });

  const container = document.createElement("div", {});
  document.body.append(container);
  let active: Element | null = null;
  const activeElement = () => (active?.isConnected ? active : document.body);
  Object.defineProperty(document, "activeElement", {
    configurable: true,
    get: activeElement,
  });
  window.HTMLElement.prototype.focus = function () {
    active = this;
  };
  const root = createRoot(container);
  await act(async () => root.render(createElement(LibraryPane)));

  function searchInput(): HTMLInputElement {
    const input = container.querySelector(
      '[data-testid="library-search"]',
    ) as HTMLInputElement | null;
    if (!input) throw new Error("library-search input missing");
    return input;
  }

  function setInputValue(input: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  }

  function keydown(target: EventTarget, key: string) {
    target.dispatchEvent(
      Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), {
        key,
        isComposing: false,
      }),
    );
  }

  async function typeSearch(value: string) {
    const input = searchInput();
    await act(async () => {
      setInputValue(input, value);
    });
  }

  return {
    container,
    activeElement,
    searchInput,
    setInputValue,
    keydown,
    typeSearch,
    useComposer,
    useLibraryFolds,
    useSelection,
    unmount: () => act(async () => root.unmount()),
  };
}

describe("LibraryPane search expansion and selection retention", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // protects=clicking Show all while searching expands only the current search for sections and subfolders without leaking into cleared or later searches; fails_when=clearing or changing a search leaves all rows expanded instead of applying FIRST_ROWS / NARROWING_FIRST_ROWS
  test("scopes Show all while searching to the current query for sections and subfolders", async () => {
    const parent = makeFolder("f-parent", "Research");
    const child = makeFolder("f-child", "Notes", parent.id);
    const docs: Document[] = [];
    const assignments: LibrarySnapshot["assignments"] = [];
    for (let i = 1; i <= 60; i += 1) {
      const top = makeDoc(`top-${i}`, `alpha-beta-top-${i}.md`);
      const sub = makeDoc(`sub-${i}`, `alpha-beta-sub-${i}.md`);
      docs.push(top, sub);
      assignments.push(
        {
          documentId: top.id,
          groupId: parent.id,
          manual: true,
          status: "assigned",
        } as unknown as LibrarySnapshot["assignments"][number],
        {
          documentId: sub.id,
          groupId: child.id,
          manual: true,
          status: "assigned",
        } as unknown as LibrarySnapshot["assignments"][number],
      );
    }

    const { container, typeSearch, useLibraryFolds, unmount } = await mountLibrary({
      documents: docs,
      groups: [parent, child],
      assignments,
    });

    const rowCount = () => container.querySelectorAll('[data-testid="library-document"]').length;

    // Unfiltered: top section shows FIRST_ROWS (8), subfolder is collapsed.
    expect(rowCount()).toBe(FIRST_ROWS);

    // Narrow with "alpha": both parent and subfolder open inline, each capped at NARROWING_FIRST_ROWS (50).
    await typeSearch("alpha");
    expect(rowCount()).toBe(NARROWING_FIRST_ROWS * 2);

    // Click Show all in both the parent section and the subfolder.
    const showAllSection = container.querySelector(
      '[data-testid="library-show-all"]',
    ) as HTMLButtonElement | null;
    const showAllSub = container.querySelector(
      '[data-testid="library-subfolder-show-all"]',
    ) as HTMLButtonElement | null;
    expect(showAllSection).not.toBeNull();
    expect(showAllSub).not.toBeNull();
    await act(async () => {
      showAllSection?.dispatchEvent(new window.Event("click", { bubbles: true }));
      showAllSub?.dispatchEvent(new window.Event("click", { bubbles: true }));
    });
    expect(rowCount()).toBe(120);
    // Persistent session fold state must NOT be mutated by search expansion.
    expect(useLibraryFolds.getState().showingAll.size).toBe(0);

    // Changing the search resets both caps back to NARROWING_FIRST_ROWS.
    await typeSearch("beta");
    expect(rowCount()).toBe(NARROWING_FIRST_ROWS * 2);

    // Clearing the search returns cleanly to FIRST_ROWS.
    await typeSearch("");
    expect(rowCount()).toBe(FIRST_ROWS);

    await unmount();
  });

  // protects=clearing a search keeps a selected Document that matched only its text instead of pruning it while deferredSearch catches up; fails_when=clearing search drops a text-matched selected Document from selection
  test("preserves selection of a text-only matched Document when clearing search", async () => {
    vi.useFakeTimers();
    const textOnly = makeDoc("doc-text", "Unrelated Name.md");
    const other = makeDoc("doc-other", "Second File.md");

    const { container, typeSearch, useSelection, unmount } = await mountLibrary({
      documents: [textOnly, other],
      groups: [],
      assignments: [],
      searchText: async (query) =>
        query === "glacier"
          ? [
              {
                documentId: textOnly.id,
                passageId: "p-1",
                pageFrom: 1,
                pageTo: 1,
                excerpt: "A glacier retreat study.",
                highlights: [{ start: 2, end: 9 }],
                atMs: null,
              },
            ]
          : [],
    });

    await typeSearch("glacier");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(container.querySelector(`[data-document-id="${textOnly.id}"]`)).not.toBeNull();
    expect(container.querySelector(`[data-document-id="${other.id}"]`)).toBeNull();

    await act(async () => {
      useSelection.getState().choose("library", { kind: "document", id: textOnly.id });
    });
    expect(useSelection.getState().items.map((item) => item.id)).toEqual([textOnly.id]);

    // Clearing search must keep doc-text selected across both urgent and deferred renders.
    await typeSearch("");
    expect(useSelection.getState().items.map((item) => item.id)).toEqual([textOnly.id]);

    await unmount();
  });

  // protects=pressing ArrowDown right after Escape or typing in Library search flushes the deferred filter before focusing the first row; fails_when=ArrowDown focuses a stale row from the previous search or loses focus when that row unmounts
  test("ArrowDown focuses the first row of the current search even right after Escape or typing (English and Chinese)", async () => {
    const board = makeFolder("f-board", "Board");
    const contracts = makeFolder("f-contracts", "Contracts");
    const financeZh = makeFolder("f-zh", "财务报表");
    const risk = makeDoc("doc-risk", "Risk register.xlsx");
    const lease = makeDoc("doc-lease", "Lease: Rotterdam warehouse.pdf");
    const agreement = makeDoc("doc-agreement", "Supply agreement.docx");
    const auditZh = makeDoc("doc-zh", "审计意见书.docx");
    const assignments = [
      { documentId: risk.id, groupId: board.id, manual: true, status: "assigned" },
      { documentId: lease.id, groupId: contracts.id, manual: true, status: "assigned" },
      { documentId: agreement.id, groupId: contracts.id, manual: true, status: "assigned" },
      { documentId: auditZh.id, groupId: financeZh.id, manual: true, status: "assigned" },
    ] as unknown as LibrarySnapshot["assignments"];

    const {
      container,
      activeElement,
      searchInput,
      setInputValue,
      keydown,
      typeSearch,
      useLibraryFolds,
      unmount,
    } = await mountLibrary({
      documents: [risk, lease, agreement, auditZh],
      groups: [board, contracts, financeZh],
      assignments,
    });

    const input = searchInput();
    const rowMain = (id: string) =>
      container.querySelector(`[data-document-id="${id}"] [data-row-main]`);

    // 1. Escape to clear -> restores the full list immediately so ArrowDown lands on Board's first row.
    await typeSearch("agreement");
    expect(container.querySelectorAll('[data-testid="library-document"]').length).toBe(1);
    input.focus();
    await act(async () => {
      flushSync(() => keydown(input, "Escape"));
      expect(input.value).toBe("");
      expect(container.querySelectorAll('[data-testid="library-document"]').length).toBe(4);
      keydown(input, "ArrowDown");
    });
    expect(activeElement()).toBe(rowMain(risk.id));

    // 2. Narrowing (English) -> urgent input updates while deferred list still holds 4 rows -> immediate ArrowDown lands on matching row, not stale Board row.
    input.focus();
    await act(async () => {
      flushSync(() => setInputValue(input, "rotterdam"));
      expect(input.value).toBe("rotterdam");
      expect(container.querySelectorAll('[data-testid="library-document"]').length).toBe(4);
      keydown(input, "ArrowDown");
    });
    expect(activeElement()).toBe(rowMain(lease.id));

    // 3. Narrowing (Chinese) -> immediate ArrowDown before transition commits: lands on 审计意见书.
    input.focus();
    await act(async () => {
      flushSync(() => setInputValue(input, "审计"));
      expect(input.value).toBe("审计");
      keydown(input, "ArrowDown");
    });
    expect(activeElement()).toBe(rowMain(auditZh.id));

    // 4. Clear button click -> immediate ArrowDown before transition commits: lands on Board's first row.
    const clearButton = container.querySelector('[data-testid="library-search-clear"]');
    expect(clearButton).not.toBeNull();
    await act(async () => {
      flushSync(() => clearButton?.dispatchEvent(new window.Event("click", { bubbles: true })));
      expect(input.value).toBe("");
      keydown(input, "ArrowDown");
    });
    expect(activeElement()).toBe(rowMain(risk.id));

    // 5. Narrowing to zero matches -> immediate ArrowDown keeps focus in the search input.
    input.focus();
    await act(async () => {
      flushSync(() => setInputValue(input, "no-such-document-xyz"));
      keydown(input, "ArrowDown");
    });
    expect(activeElement()).toBe(input);

    // 6. All sections folded -> Escape -> immediate ArrowDown focuses the first section head.
    await typeSearch("agreement");
    await act(async () => {
      useLibraryFolds.getState().setAll([board.id, contracts.id, financeZh.id], false);
    });
    input.focus();
    await act(async () => {
      flushSync(() => keydown(input, "Escape"));
      keydown(input, "ArrowDown");
    });
    const firstHead = container.querySelector('[data-section="f-board"] [data-tree-row]');
    expect(firstHead).not.toBeNull();
    expect(activeElement()).toBe(firstHead);

    await unmount();
  });

  // protects=pressing Enter right after changing or clearing a zero-match Library search never submits the stale query; fails_when=Enter fires askAbout with the previous deferredSearch query
  test("Enter does not submit a stale zero-match search right after Escape or editing", async () => {
    vi.useFakeTimers();
    const doc = makeDoc("doc-agreement", "Supply agreement.docx");
    const { searchInput, setInputValue, keydown, typeSearch, useComposer, unmount } =
      await mountLibrary({
        documents: [doc],
        groups: [],
        assignments: [],
      });

    await typeSearch("zzzzz");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });

    const input = searchInput();
    input.focus();
    await act(async () => {
      flushSync(() => keydown(input, "Escape"));
      keydown(input, "Enter");
    });
    expect(useComposer.getState().askWanted).toBeNull();

    await typeSearch("zzzzz");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    input.focus();
    await act(async () => {
      flushSync(() => setInputValue(input, "agreement"));
      keydown(input, "Enter");
    });
    expect(useComposer.getState().askWanted).toBeNull();

    await unmount();
  });

  // protects=clearing Library search restores sub-Folder fold state synchronously and pressing ArrowLeft or clicking a search-expanded sub-Folder never flips its saved fold state open; fails_when=ArrowLeft after clearing search or while narrowing flips saved subOpen from false to true and pins the sub-Folder open
  test("clearing search and pressing ArrowLeft on a sub-Folder keeps or closes its fold state", async () => {
    const thesis = makeFolder("f-thesis", "Thesis: urban heat");
    const chapter = makeFolder("f-chapter", "Chapter 2", thesis.id);
    const notes = makeDoc("doc-notes", "Overview.md");
    const sensor = makeDoc("doc-sensor", "Sensor readings.md");
    const assignments = [
      { documentId: notes.id, groupId: thesis.id, manual: true, status: "assigned" },
      { documentId: sensor.id, groupId: chapter.id, manual: true, status: "assigned" },
    ] as unknown as LibrarySnapshot["assignments"];

    const { container, searchInput, setInputValue, keydown, typeSearch, useLibraryFolds, unmount } =
      await mountLibrary({
        documents: [notes, sensor],
        groups: [thesis, chapter],
        assignments,
      });

    const subfolderButton = () =>
      container.querySelector('[data-testid="library-subfolder-name"]') as HTMLButtonElement | null;
    const subfolderToggle = () =>
      container.querySelector(
        '[data-testid="library-subfolder-toggle"]',
      ) as HTMLButtonElement | null;

    expect(subfolderButton()?.getAttribute("aria-expanded")).toBe("false");
    expect(useLibraryFolds.getState().subOpen.has(chapter.id)).toBe(false);

    // Narrow to the Document inside the closed sub-Folder: it opens inline while narrowing.
    await typeSearch("Sensor");
    expect(subfolderButton()?.getAttribute("aria-expanded")).toBe("true");

    // 1. Pressing ArrowLeft or clicking while narrowing must not flip saved subOpen from false to true.
    await act(async () => {
      const btn = subfolderButton();
      if (!btn) throw new Error("subfolder button missing");
      btn.focus();
      keydown(btn, "ArrowLeft");
    });
    expect(useLibraryFolds.getState().subOpen.has(chapter.id)).toBe(false);
    await act(async () => {
      subfolderToggle()?.dispatchEvent(new window.Event("click", { bubbles: true }));
    });
    expect(useLibraryFolds.getState().subOpen.has(chapter.id)).toBe(false);

    // 2. Clearing search then immediately focusing the sub-Folder and pressing ArrowLeft keeps it closed.
    const input = searchInput();
    await act(async () => {
      flushSync(() => setInputValue(input, ""));
      const btn = subfolderButton();
      if (!btn) throw new Error("subfolder button missing");
      btn.focus();
      keydown(btn, "ArrowLeft");
    });
    expect(subfolderButton()?.getAttribute("aria-expanded")).toBe("false");
    expect(useLibraryFolds.getState().subOpen.has(chapter.id)).toBe(false);

    // ArrowRight opens it again.
    await act(async () => {
      const btn = subfolderButton();
      if (!btn) throw new Error("subfolder button missing");
      keydown(btn, "ArrowRight");
    });
    expect(subfolderButton()?.getAttribute("aria-expanded")).toBe("true");
    expect(useLibraryFolds.getState().subOpen.has(chapter.id)).toBe(true);

    // 3. With the sub-Folder saved open, searching then clearing and immediately pressing ArrowLeft closes it.
    await typeSearch("Sensor");
    await act(async () => {
      flushSync(() => setInputValue(input, ""));
      const btn = subfolderButton();
      if (!btn) throw new Error("subfolder button missing");
      btn.focus();
      keydown(btn, "ArrowLeft");
    });
    expect(subfolderButton()?.getAttribute("aria-expanded")).toBe("false");
    expect(useLibraryFolds.getState().subOpen.has(chapter.id)).toBe(false);

    await unmount();
  });
});
