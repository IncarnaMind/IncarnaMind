import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type { Mind } from "../../src/core/api";

const bridge = vi.hoisted(() => ({
  getFigureScheduleChange: vi.fn(),
  on: () => () => undefined,
}));
const reportError = vi.hoisted(() => vi.fn());
vi.mock("../../src/renderer/src/core", () => ({ core: bridge }));
vi.mock("../../src/renderer/src/store", async () => {
  const { create } = await import("zustand");
  return {
    useAppStore: create(() => ({ documents: [], minds: [], library: null, reportError })),
  };
});
vi.mock("../../src/renderer/src/mindCheck", () => ({
  startCheckAsking: vi.fn(),
  useMindCheck: vi.fn(),
}));
vi.mock("../../src/renderer/src/askedAgent", () => ({ checkAsked: vi.fn() }));
vi.mock("../../src/renderer/src/checks", () => ({ useChecks: vi.fn() }));
vi.mock("../../src/renderer/src/editor/openEditors", () => ({ mindEditor: vi.fn() }));
vi.mock("../../src/renderer/src/editor/reviewPick", () => ({ scrollMindTo: vi.fn() }));
vi.mock("../../src/renderer/src/editor/figurePlaces", () => ({ figurePlace: vi.fn() }));

const { useFigureSchedule } = await import("../../src/renderer/src/figures");
const { useAppStore } = await import("../../src/renderer/src/store");

let root: Root;
beforeEach(() => {
  const page = new DOMParser().parseFromString("<div></div>", "text/html");
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", page.defaultView);
  vi.stubGlobal("HTMLElement", page.defaultView.HTMLElement);
  vi.stubGlobal("Node", page.defaultView.Node);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(page.querySelector("div") as unknown as HTMLElement);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const NOTE = { id: "note", title: "Tides", folderId: null } as Mind;
const show = (minds: Mind[]) => act(async () => useAppStore.setState({ minds }));

// protects=deleting a Note whose figure table is open ends with its Undo alone, not with an error (#5175); fails_when=the table asks for the schedule of a Note that left the list, or no longer asks once Undo brings it back
test("a figure table still open asks nothing about a Note being deleted, and asks again once Undo brings it back", async () => {
  bridge.getFigureScheduleChange.mockImplementation(async () => {
    if (useAppStore.getState().minds.length === 0) throw new Error("This Note doesn’t exist.");
    return {
      token: "1",
      since: null,
      from: 0,
      to: 0,
      shift: 0,
      mindId: "note",
      basis: "",
      rows: [],
    };
  });
  const doc = new Y.Doc();
  const Table = () => {
    useFigureSchedule("note", doc);
    return null;
  };
  await show([NOTE]);
  await act(async () => root.render(createElement(Table)));
  const asked = bridge.getFigureScheduleChange.mock.calls.length;
  expect(asked).toBeGreaterThan(0);

  await show([]);
  expect(bridge.getFigureScheduleChange).toHaveBeenCalledTimes(asked);
  expect(reportError).not.toHaveBeenCalled();

  await show([NOTE]);
  expect(bridge.getFigureScheduleChange.mock.calls.length).toBeGreaterThan(asked);
});
