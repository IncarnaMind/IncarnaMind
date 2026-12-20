import type { Editor } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { COUNT_IDLE_MS } from "../../src/renderer/src/editor/WordCount";

const state = vi.hoisted(() => ({
  running: true,
  asking: false,
  checks: "chk-1@2026-12-20T00:00:00.000Z",
  documentsAddedSinceChecks: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@tiptap/react", () => ({
  useEditorState: () => state.checks,
}));
vi.mock("../../src/renderer/src/checks", () => ({
  useChecks: (selector: (s: { running: Record<string, unknown> }) => unknown) =>
    selector({ running: state.running ? { "mind-1": { requestId: "r1" } } : {} }),
}));
vi.mock("../../src/renderer/src/mindCheck", () => ({
  startMindCheck: vi.fn(),
  useMindCheck: (selector: (s: { asking: Record<string, unknown> }) => unknown) =>
    selector({ asking: state.asking ? { "mind-1": { mode: "all" } } : {} }),
}));
vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: (
    selector: (s: { status: { kind: string }; documents: never[]; library: object }) => unknown,
  ) => selector({ status: { kind: "ready" }, documents: [], library: {} }),
}));
vi.mock("../../src/renderer/src/core", () => ({
  core: {
    documentsAddedSinceChecks: state.documentsAddedSinceChecks,
  },
}));

import { useWatchAddedDocuments } from "../../src/renderer/src/editor/AddedDocumentsLine";

const dom = new DOMParser().parseFromString(
  "<!doctype html><html><head></head><body></body></html>",
  "text/html",
);
Object.assign(globalThis, {
  window: dom.defaultView,
  document: dom,
  HTMLElement: dom.defaultView.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});

function Harness() {
  useWatchAddedDocuments({} as Editor, "mind-1");
  return null;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  state.running = true;
  state.asking = false;
  state.checks = "chk-1@2026-12-20T00:00:00.000Z";
  state.documentsAddedSinceChecks.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

test("useWatchAddedDocuments skips querying while a Check is running and queries once it finishes", () => {
  act(() => root.render(createElement(Harness)));
  act(() => {
    vi.advanceTimersByTime(COUNT_IDLE_MS + 50);
  });
  expect(state.documentsAddedSinceChecks).not.toHaveBeenCalled();

  // Check marks land while still running: still no query.
  state.checks = "chk-1@2026-12-20T00:00:00.000Z chk-2@2026-12-20T00:00:01.000Z";
  act(() => root.render(createElement(Harness)));
  act(() => {
    vi.advanceTimersByTime(COUNT_IDLE_MS + 50);
  });
  expect(state.documentsAddedSinceChecks).not.toHaveBeenCalled();

  // Check finishes: now it queries once.
  state.running = false;
  act(() => root.render(createElement(Harness)));
  act(() => {
    vi.advanceTimersByTime(COUNT_IDLE_MS + 50);
  });
  expect(state.documentsAddedSinceChecks).toHaveBeenCalledTimes(1);
  expect(state.documentsAddedSinceChecks).toHaveBeenCalledWith("mind-1");
});
