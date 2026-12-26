import { afterEach, describe, expect, test, vi } from "vitest";
import type { Document } from "../../src/core/api";
import type { BlockedFile } from "../../src/core/documents/blockedFiles";
import { createSavedAgain } from "../../src/core/documents/savedAgain";
import type { Database } from "../../src/core/storage";
import { unreadAskKey } from "../../src/shared/unreadFiles";

const emptyDb = { all: () => [] } as unknown as Database;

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

afterEach(() => {
  vi.useRealTimers();
});

describe("savedAgain after a held file is read", () => {
  // protects=a held file marked late clears from unread as soon as its new version is read, even while the folder watcher's settle window still holds its path (#1741); fails_when=savedAgain.unread keeps returning the Document after extraction finished
  test("clears late once the queued version finishes reading even if library.savedAgain still lists the settling path", async () => {
    vi.useFakeTimers();
    let status = "ready";
    let blocked: BlockedFile | undefined = { why: "held", changed: true };
    let settling = true;

    const savedAgain = createSavedAgain({
      db: emptyDb,
      library: {
        lookAgain: async () => undefined,
        blocked: (path) => (path === "/tmp/facts.md" ? blocked : undefined),
        changedUnread: () => (blocked?.changed ? [{ id: "facts", why: blocked.why }] : []),
        savedAgain: () => (settling ? ["facts"] : []),
      },
      row: (id) => (id === "facts" ? { path: "/tmp/facts.md", status } : undefined),
      isPaused: () => false,
      isClosed: () => false,
    });

    const settlingCheck = savedAgain.settled();
    await vi.advanceTimersByTimeAsync(5_500);
    await settlingCheck;
    expect(savedAgain.unread()).toEqual([{ id: "facts", why: "held" }]);

    // The holding program closes its handle: the file is hashed and queued, then extracted,
    // while the folder watcher still holds its path in the settle window.
    blocked = undefined;
    status = "queued";
    savedAgain.changed("facts");
    status = "ready";

    expect(savedAgain.unread()).toEqual([]);

    settling = false;
    expect(savedAgain.unread()).toEqual([]);
  });

  // protects=a held file marked late that turns out readable and unchanged clears from unread via clear() even while its watcher settle window is still open (#1741); fails_when=savedAgain.unread stays non-empty until the settle timer fires with no status event
  test("clear() removes late for a held file verified readable without a new version", async () => {
    vi.useFakeTimers();
    let blocked: BlockedFile | undefined = { why: "held", changed: true };

    const savedAgain = createSavedAgain({
      db: emptyDb,
      library: {
        lookAgain: async () => undefined,
        blocked: (path) => (path === "/tmp/facts.md" ? blocked : undefined),
        changedUnread: () => (blocked?.changed ? [{ id: "facts", why: blocked.why }] : []),
        savedAgain: () => ["facts"],
      },
      row: (id) => (id === "facts" ? { path: "/tmp/facts.md", status: "ready" } : undefined),
      isPaused: () => false,
      isClosed: () => false,
    });

    const settlingCheck = savedAgain.settled();
    await vi.advanceTimersByTimeAsync(5_500);
    await settlingCheck;
    expect(savedAgain.unread()).toEqual([{ id: "facts", why: "held" }]);

    blocked = undefined;
    savedAgain.clear("facts");
    expect(savedAgain.unread()).toEqual([]);
  });

  // protects=unreadAskKey changes when one Document finishes reading even while another Document is still extracting (#1741); fails_when=a shared boolean hides the first Document's completion
  test("unreadAskKey changes when one Document finishes reading while another is still extracting", () => {
    const bothReading = unreadAskKey(
      [docOf({ id: "facts", status: "extracting" }), docOf({ id: "other", status: "extracting" })],
      [],
      null,
    );
    const factsReady = unreadAskKey(
      [docOf({ id: "facts", status: "ready" }), docOf({ id: "other", status: "extracting" })],
      [],
      null,
    );
    expect(factsReady).not.toBe(bothReading);
  });
});
