import { DOMParser } from "linkedom";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Document, UnreadFile } from "../../src/core/api";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const dom = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
vi.stubGlobal("document", dom);
vi.stubGlobal("window", dom.defaultView);

let currentUnread: UnreadFile[] = [];
const listUnreadFiles = vi.fn(async () => currentUnread);

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: () => () => undefined,
    listUnreadFiles,
    annotationCounts: async () => ({}),
  },
  files: {},
}));

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useAppStore } = await import("../../src/renderer/src/store");
const { useUnreadFiles } = await import("../../src/renderer/src/unreadFiles");

function docOf(overrides: Partial<Document> & { id: string }): Document {
  return {
    name: overrides.id,
    title: null,
    kind: "markdown",
    path: `/tmp/${overrides.id}.md`,
    sourceKind: "linked-folder",
    linkedFolderId: "folder-1",
    relativePath: `${overrides.id}.md`,
    vaultRoot: null,
    size: 100,
    contentHash: "hash-1",
    status: "ready",
    failure: null,
    fileStatus: "available",
    fileBlocked: undefined,
    unreadParts: null,
    unreadPartsUnknown: false,
    notCited: false,
    ownFile: false,
    counted: true,
    readHiddenSheets: false,
    meetingMindId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    fileMtimeMs: 1000,
    tags: [],
    aliases: [],
    reference: null,
    source: null,
    importedNoteId: null,
    speakers: null,
    ...overrides,
  } as Document;
}

let root: Root | null = null;
let container: HTMLElement;

function Probe() {
  const files = useUnreadFiles(null);
  return createElement("div", { "data-testid": "unread-count" }, String(files.length));
}

beforeEach(() => {
  currentUnread = [];
  listUnreadFiles.mockClear();
  useAppStore.setState({
    documents: [docOf({ id: "facts", contentHash: "old-hash" })],
    linkedFolders: [],
    library: null,
  });
  container = dom.createElement("div", {});
  dom.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = null;
  }
  container.remove();
});

// protects=useUnreadFiles asks again when a listed unread Document's contentHash changes even if queued and extracting updates coalesced into one ready batch (#1741); fails_when=all-unread stays shown after the file is read
test("useUnreadFiles re-asks when a listed unread Document finishes reading in a coalesced batch", async () => {
  currentUnread = [
    {
      id: "facts",
      documentId: "facts",
      name: "facts.md",
      reason: "changed-held",
      extension: null,
      pages: [],
    },
  ];
  await act(async () => {
    root?.render(createElement(Probe));
  });
  expect(container.textContent).toBe("1");

  // Extraction finishes inside a single batched update: status stays "ready" and fileBlocked is
  // already undefined, only contentHash changed.
  currentUnread = [];
  await act(async () => {
    useAppStore.setState({
      documents: [docOf({ id: "facts", contentHash: "new-hash" })],
    });
  });

  expect(container.textContent).toBe("0");
});
