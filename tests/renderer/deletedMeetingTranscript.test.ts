/**
 * Deleting a Meeting's Note while its Transcript Document is open in Document Viewer must not
 * trigger a 404 reload or a `NotFoundError` IPC call:
 * 1. `TranscriptView` does not re-fetch the VTT file when `meeting` disappears from `useMeetings`
 *    while `document.contentHash` is unchanged.
 * 2. `optimisticDeleteMind` removes any joined Transcript Document (`meetingMindId === id`)
 *    alongside its Mind and restores it if the delete reverts or is undone.
 */
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Document, Meeting, Mind } from "../../src/core/api";

const dom = new DOMParser().parseFromString(
  "<!doctype html><html><head></head><body></body></html>",
  "text/html",
);
Object.assign(globalThis, {
  window: dom.defaultView,
  document: dom.defaultView.document,
  Node: dom.defaultView.Node,
  Element: dom.defaultView.Element,
  HTMLElement: dom.defaultView.HTMLElement,
  SVGElement: dom.defaultView.SVGElement,
  DocumentFragment: dom.defaultView.DocumentFragment,
  requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  IntersectionObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  MutationObserver: class {
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  },
  IS_REACT_ACT_ENVIRONMENT: true,
});

const loadDocumentBytesMock = vi.fn<() => Promise<Uint8Array>>();
const deleteMindMock = vi.fn<() => Promise<void>>();

vi.mock("../../src/renderer/src/viewer/documentBytes", () => ({
  loadDocumentBytes: loadDocumentBytesMock,
  MissingDocumentError: class MissingDocumentError extends Error {},
  TooLargeDocumentError: class TooLargeDocumentError extends Error {},
}));

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: () => () => {},
    deleteMind: deleteMindMock,
    restoreDeleted: vi.fn(async () => ({ restored: [], skipped: [] })),
    readDocumentText: vi.fn(async () => ({ pages: [] })),
    listCanvases: vi.fn(async () => []),
  },
  files: { logError: vi.fn() },
  wasAskedError: () => false,
}));

const { useMeetings } = await import("../../src/renderer/src/meetings");
const { TranscriptView } = await import("../../src/renderer/src/viewer/TranscriptView");
const { optimisticDeleteMind } = await import("../../src/renderer/src/libraryDeletes");

const TRANSCRIPT_DOC: Document = {
  id: "doc-tr-1",
  name: "Meeting, Jan 1",
  kind: "transcript",
  status: "ready",
  contentHash: "hash-vtt-1",
  meetingMindId: "mind-m-1",
  createdAt: "2027-01-01T00:00:00.000Z",
  updatedAt: "2027-01-01T00:00:00.000Z",
} as unknown as Document;

const MEETING: Meeting = {
  id: "meet-1",
  mindId: "mind-m-1",
  status: "stopped",
  audio: { state: "none" },
  transcript: {
    documentId: "doc-tr-1",
    lines: 5,
    state: "saved",
    partials: [],
  },
} as unknown as Meeting;

const MIND: Mind = {
  id: "mind-m-1",
  title: "Meeting, Jan 1",
  kind: "note",
  folderId: null,
  createdAt: "2027-01-01T00:00:00.000Z",
  updatedAt: "2027-01-01T00:00:00.000Z",
} as unknown as Mind;

describe("deleting a Meeting Note while its Transcript is open", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    loadDocumentBytesMock.mockReset();
    deleteMindMock.mockReset();
    useMeetings.setState({ meetings: [MEETING] });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  // protects=TranscriptView does not re-fetch the VTT file (404) when its Meeting disappears from useMeetings before documents.changed arrives; fails_when=version changes from hash:5:saved: to hash:0:: on meeting removal
  it("does not reload the Transcript file when its Meeting disappears from useMeetings", async () => {
    const vtt = new TextEncoder().encode("WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHello world.\n");
    loadDocumentBytesMock.mockResolvedValue(vtt);

    await act(async () => {
      root.render(
        createElement(TranscriptView, {
          document: TRANSCRIPT_DOC,
          target: { documentId: TRANSCRIPT_DOC.id, request: 1 },
        }),
      );
    });
    expect(loadDocumentBytesMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      useMeetings.setState({ meetings: [] });
    });
    expect(loadDocumentBytesMock).toHaveBeenCalledTimes(1);
  });

  // protects=optimisticDeleteMind removes joined Transcript Documents immediately with the Mind and restores them if the delete fails; fails_when=Transcript Document lingers in store.documents while core.deleteMind runs
  it("optimistically removes a Meeting's Transcript Document alongside its Mind and restores it on revert", async () => {
    let state = {
      minds: [MIND],
      documents: [TRANSCRIPT_DOC],
      linkedFolders: [],
      library: null,
    };
    const host = {
      get: () => state as never,
      set: (fn: (s: typeof state) => Partial<typeof state>) => {
        state = { ...state, ...fn(state) };
      },
      flushDocumentUpdates: () => {},
    };

    const rejectBox: { fn: ((err: Error) => void) | null } = { fn: null };
    deleteMindMock.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectBox.fn = reject;
        }),
    );

    const pending = optimisticDeleteMind(host as never, MIND.id);
    expect(state.minds).toHaveLength(0);
    expect(state.documents).toHaveLength(0);

    rejectBox.fn?.(new Error("delete failed"));
    await pending;
    expect(state.minds).toHaveLength(1);
    expect(state.documents).toHaveLength(1);
    expect(state.documents[0]?.id).toBe(TRANSCRIPT_DOC.id);
  });
});
