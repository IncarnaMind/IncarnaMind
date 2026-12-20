/**
 * All's no-access banner and empty-filter states:
 * - The fallback no-access notice for all folders shows only when no folder is selected.
 * - While a folder has no access, a filter that matches nothing still shows `all-no-matches` with
 *   its clear action.
 */
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Document, LibraryGroup, LinkedFolder } from "../../src/core/api";

const REFUSED_LINKED: LinkedFolder = {
  id: "lf-refused",
  path: "/tmp/Locked",
  folderId: "fg-refused",
  status: "unavailable",
  noAccess: "permissions",
  layout: "flat",
  progress: { files: 0, indexed: 0 },
  onlineOnly: { files: 0, bytes: 0, downloading: false },
  unsupportedFiles: 0,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

const OTHER_GROUP: LibraryGroup = {
  id: "grp-other",
  name: "Other folder",
  description: "",
  parentId: null,
  keepInside: false,
  countsOwnFiles: false,
  boundFolderId: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

const REFUSED_GROUP: LibraryGroup = {
  id: "grp-refused",
  name: "Locked",
  description: "",
  parentId: null,
  keepInside: false,
  countsOwnFiles: false,
  boundFolderId: "fg-refused",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

const CACHED_DOC: Document = {
  id: "doc-1",
  name: "Report.md",
  kind: "markdown",
  contentHash: "h-1",
  path: "/tmp/Locked/Report.md",
  fileStatus: "unavailable",
  keptByApp: false,
  linkedFolderId: "lf-refused",
  size: 100,
  pageCount: null,
  status: "ready",
  progress: null,
  scan: null,
  failure: null,
  unreadParts: null,
  unreadPartsUnknown: false,
  readHiddenSheets: false,
  folderId: "fg-refused",
  tags: [],
  creationDate: null,
  modifiedAt: null,
  fileCreatedAt: null,
  properties: null,
  title: null,
  web: null,
  reference: null,
  ownFile: null,
  convertedFrom: null,
  notCited: false,
  found: null,
  yourNote: null,
  meetingMindId: null,
  speakers: null,
  importedAs: null,
  handedBy: null,
  citedBy: null,
  textEncoding: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

describe("AllPage no-access banner and empty-filter state", () => {
  let root: Root | null = null;
  let container: HTMLElement;
  let AllPage: ComponentType;
  let useAppStore: typeof import("../../src/renderer/src/store").useAppStore;
  let useAllView: typeof import("../../src/renderer/src/allView").useAllView;

  beforeEach(async () => {
    const doc = new DOMParser().parseFromString(
      "<!doctype html><html><body><div id='root'></div></body></html>",
      "text/html",
    );
    const win = doc.defaultView;
    const bridge = new Proxy(
      { on: () => () => undefined },
      {
        get: (each, name) =>
          name in each ? each[name as keyof typeof each] : () => Promise.resolve([]),
      },
    );
    Object.assign(win, { incarnamind: bridge, incarnamindFiles: bridge });
    const globals: Record<string, unknown> = {
      window: win,
      document: doc,
      HTMLElement: win.HTMLElement,
      HTMLInputElement: win.HTMLInputElement,
      HTMLTextAreaElement: win.HTMLTextAreaElement,
      HTMLSelectElement: win.HTMLSelectElement,
      Element: win.Element,
      Event: win.Event,
      Node: win.Node,
      navigator: { platform: "MacIntel", userAgent: "Mac", languages: ["en"] },
      ResizeObserver: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
      CSS: { escape: (value: string) => value.replace(/([^\w-])/g, "\\$1") },
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
    container = doc.getElementById("root") as HTMLElement;
    root = createRoot(container);

    const storePath = "../../src/renderer/src/store";
    const viewPath = "../../src/renderer/src/allView";
    const pagePath = "../../src/renderer/src/components/all/AllPage";
    useAppStore = (await import(storePath)).useAppStore;
    useAllView = (await import(viewPath)).useAllView;
    AllPage = (await import(pagePath)).AllPage;

    useAppStore.setState({
      documents: [],
      minds: [],
      folders: [],
      linkedFolders: [],
      library: { groups: [], deletedGroups: [], assignments: [] },
    });
    useAllView.setState({
      filter: "all",
      search: "",
      folderIds: new Set(),
      kinds: new Set(),
      batchIds: null,
    });
  });

  afterEach(async () => {
    await act(async () => {
      await Promise.resolve();
      root?.unmount();
    });
    root = null;
    vi.unstubAllGlobals();
  });

  // protects=the fallback no-access notice for all folders shows only when no folder is selected, never on another selected folder's page; fails_when=selecting an empty folder shows another folder's no-access banner
  test("shows the all-folders no-access line only when no folder is selected", async () => {
    useAppStore.setState({
      linkedFolders: [REFUSED_LINKED],
      library: { groups: [OTHER_GROUP], deletedGroups: [], assignments: [] },
    });

    // No folder selected and nothing in All: shows the fallback no-access notice.
    await act(async () => {
      root?.render(createElement(AllPage));
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="linked-folder-no-access"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="all-empty"]')).toBeNull();

    // Selecting another folder hides the unrelated folder's no-access notice and shows All's empty state.
    await act(async () => {
      useAllView.setState({ folderIds: new Set([OTHER_GROUP.id]) });
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="linked-folder-no-access"]')).toBeNull();
    expect(container.querySelector('[data-testid="all-empty"]')).not.toBeNull();
  });

  // protects=empty views on All (including Made by AI, Documents, Meetings, and an empty Folder) still show all-empty ("Nothing here yet") when nothing exists yet, while filters matching nothing among existing items show all-no-matches with Clear; fails_when=empty Made by AI shows all-no-matches instead of all-empty
  test("shows Nothing here yet for empty views like Made by AI when nothing exists yet", async () => {
    useAppStore.setState({
      documents: [],
      linkedFolders: [],
      library: { groups: [OTHER_GROUP], deletedGroups: [], assignments: [] },
    });

    await act(async () => {
      root?.render(createElement(AllPage));
      await Promise.resolve();
    });

    for (const view of [
      { filter: "all" as const, folderIds: new Set<string>() },
      { filter: "added" as const, folderIds: new Set<string>() },
      { filter: "ai" as const, folderIds: new Set<string>() },
      { filter: "meetings" as const, folderIds: new Set<string>() },
      { filter: "all" as const, folderIds: new Set([OTHER_GROUP.id]) },
    ]) {
      await act(async () => {
        useAllView.setState({ ...view, search: "", kinds: new Set(), batchIds: null });
        await Promise.resolve();
      });
      expect(container.querySelector('[data-testid="all-empty"]')?.textContent).toContain(
        "Nothing here yet",
      );
      expect(container.querySelector('[data-testid="all-no-matches"]')).toBeNull();
    }

    // Once items exist in the Library, Made by AI matching none of them shows No matching items with Clear.
    await act(async () => {
      useAppStore.setState({ documents: [CACHED_DOC] });
      useAllView.setState({ filter: "ai", folderIds: new Set(), search: "" });
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="all-empty"]')).toBeNull();
    expect(container.querySelector('[data-testid="all-no-matches"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="all-clear-all"]')).not.toBeNull();
  });

  // protects=while a folder has no access, an active filter matching nothing still shows all-no-matches with its Clear action (both with cached items and with zero items); fails_when=noAccess suppresses all-no-matches and its clear button
  test("still shows no-matches and its clear button when a filter matches nothing while a folder has no access", async () => {
    // Case 1: refused folder has cached Documents, search matches nothing.
    useAppStore.setState({
      documents: [CACHED_DOC],
      linkedFolders: [REFUSED_LINKED],
      library: { groups: [REFUSED_GROUP], deletedGroups: [], assignments: [] },
    });
    useAllView.setState({
      folderIds: new Set([REFUSED_GROUP.id]),
      search: "nothing-matches-this",
    });

    await act(async () => {
      root?.render(createElement(AllPage));
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="linked-folder-no-access"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="all-no-matches"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="all-clear-all"]')).not.toBeNull();

    // Case 2: Library has 0 items, fallback noAccess is shown on All, and a search filter is active.
    await act(async () => {
      useAppStore.setState({
        documents: [],
        linkedFolders: [REFUSED_LINKED],
        library: { groups: [], deletedGroups: [], assignments: [] },
      });
      useAllView.setState({
        folderIds: new Set(),
        search: "nothing-matches-this",
      });
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="linked-folder-no-access"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="all-no-matches"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="all-clear-all"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="all-empty"]')).toBeNull();
  });

  // protects=UnreadableFoldersLine renders can't-read wording for non-permission errors (EIO) and not-allowed wording only for EACCES/EPERM; fails_when=EIO renders "isn't allowed to read"
  test("shows can't-read wording for EIO unreadable subfolder and not-allowed only for EACCES", async () => {
    const watchingWithIo: LinkedFolder = {
      ...REFUSED_LINKED,
      status: "watching",
      noAccess: undefined,
      unreadableFolders: { first: "Disk", count: 1, codes: ["EIO"] },
    };
    useAppStore.setState({
      documents: [CACHED_DOC],
      linkedFolders: [watchingWithIo],
      library: { groups: [REFUSED_GROUP], deletedGroups: [], assignments: [] },
    });
    useAllView.setState({ folderIds: new Set([REFUSED_GROUP.id]) });

    await act(async () => {
      root?.render(createElement(AllPage));
      await Promise.resolve();
    });
    expect(
      container.querySelector('[data-testid="linked-folder-unreadable-folders"]')?.textContent,
    ).toBe("IncarnaMind couldn’t read “Disk” in this folder.");

    await act(async () => {
      useAppStore.setState({
        linkedFolders: [
          { ...watchingWithIo, unreadableFolders: { first: "Disk", count: 1, codes: ["EACCES"] } },
        ],
      });
      await Promise.resolve();
    });
    expect(
      container.querySelector('[data-testid="linked-folder-unreadable-folders"]')?.textContent,
    ).toBe("IncarnaMind isn’t allowed to read “Disk” in this folder.");
  });
});
