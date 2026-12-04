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
    { useAppStore },
    { useLibraryFolds },
    { useSelection },
    { LibraryPane },
  ] = await Promise.all([
    import("../../src/renderer/src/commands/registry"),
    import("../../src/renderer/src/commands/addDocuments"),
    import("../../src/renderer/src/store"),
    import("../../src/renderer/src/libraryFolds"),
    import("../../src/renderer/src/selection"),
    import("../../src/renderer/src/components/LibraryPane"),
  ]);
  for (const command of addDocumentCommands) {
    if (!commands.get(command.id)) commands.register(command);
  }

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
  });

  const container = document.createElement("div", {});
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(LibraryPane)));

  async function typeSearch(value: string) {
    const input = container.querySelector(
      '[data-testid="library-search"]',
    ) as HTMLInputElement | null;
    if (!input) throw new Error("library-search input missing");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(input, value);
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
  }

  return {
    container,
    typeSearch,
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
});
