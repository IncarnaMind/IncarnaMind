import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CoreApi, Meeting, MeetingSummaryItem } from "../../src/core/api";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";

const api = vi.hoisted(() => ({
  sources: vi.fn<CoreApi["getMeetingSummaryItemSources"]>(),
  store: { documents: [{ id: "transcript", contentHash: "live" }] },
}));
vi.mock("../../src/renderer/src/core", () => ({
  core: { getMeetingSummaryItemSources: api.sources, on: () => () => undefined },
}));
vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: (read: (state: typeof api.store) => unknown) => read(api.store),
}));
vi.mock("../../src/renderer/src/transcripts", () => ({ openTranscriptOfNote: vi.fn() }));
vi.mock("../../src/renderer/src/i18n", () => ({
  useT: () => (key: MessageKey, params?: MessageParams) => translate("en", key, params),
}));

const monday = "The launch is on Monday.";
const friday = "Correction, the launch is on Friday.";
const item: MeetingSummaryItem = {
  id: 1,
  kind: "decision",
  status: "active",
  text: "Launch on Friday.",
};
const startedAt = "2026-11-20T12:00:00Z";
const stoppedAt = "2026-11-20T12:01:00Z";
const meeting: Meeting = {
  id: "meeting",
  mindId: "note",
  kind: "meeting",
  status: "stopped",
  pausedBy: null,
  systemAudio: false,
  sources: { system: "off", microphone: "off" },
  recordedMs: 60_000,
  recordingSince: null,
  gaps: [],
  startedAt,
  stoppedAt,
  audio: { kept: false, expiresAt: null, deletedAt: null, keptUntilDeleted: false },
  saveError: null,
  transcript: {
    documentId: "transcript",
    state: "saved",
    lines: 2,
    partials: [],
    model: null,
    cloud: null,
    fellBack: null,
    savedPath: null,
    separating: false,
    problem: null,
  },
  health: { realTimeFactor: null, measuredMs: 0, keepsUp: null, events: [] },
  microphonePausedAtMs: null,
  help: null,
  helps: [],
  helpTemplate: null,
  fill: null,
  summary: { text: "Launch on Friday.", throughMs: 60_000, state: "ready", items: [item] },
  createdAt: startedAt,
  updatedAt: stoppedAt,
};
const speech = (lines: string[]) => ({
  documentId: "transcript",
  sources: lines.map((text, index) => ({
    startMs: index * 2000,
    endMs: index * 2000 + 1500,
    text,
  })),
});

let root: Root;
let container: HTMLElement;
let Items: ComponentType<{
  meeting: Meeting;
  items: readonly MeetingSummaryItem[];
  focusSummary(): void;
}>;

beforeEach(async () => {
  vi.resetAllMocks();
  const doc = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
  const window = doc.defaultView;
  for (const [name, value] of Object.entries({
    window,
    document: doc,
    Node: window.Node,
    HTMLElement: window.HTMLElement,
    Event: window.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    vi.stubGlobal(name, value);
  }
  api.store.documents[0] = { id: "transcript", contentHash: "live" };
  container = doc.createElement("div", {});
  doc.body.append(container);
  root = createRoot(container);
  const path = "../../src/renderer/src/components/meetings/MeetingSummaryItems.tsx";
  ({ MeetingSummaryItems: Items } = await import(path));
});
afterEach(async () => {
  await act(() => root.unmount());
  vi.unstubAllGlobals();
});

const show = () =>
  act(() => root.render(createElement(Items, { meeting, items: [item], focusSummary: () => {} })));
const original = () => {
  const button = container.querySelector<HTMLButtonElement>(
    '[data-testid="meeting-summary-item-original"]',
  );
  if (!button) throw new Error("Expected the Original speech button.");
  return button;
};
const quotes = () =>
  [...container.querySelectorAll('[data-testid="meeting-summary-item-sources"] blockquote')].map(
    (quote) => quote.textContent,
  );

// protects=original speech left open while the Library reads the file Stop saved shows all of it once that reading lands (#1741); fails_when=the panel closes, or keeps what the Library read before
test("original speech left open shows the Transcript's newest reading once it lands, and a closed one waits to be opened", async () => {
  api.sources.mockResolvedValueOnce(speech([monday])).mockResolvedValue(speech([monday, friday]));
  await show();
  await act(() => original().click());
  expect(quotes()).toEqual([monday]);

  api.store.documents[0] = { id: "transcript", contentHash: "saved" };
  await show();
  expect(original().getAttribute("aria-expanded")).toBe("true");
  expect(quotes()).toEqual([monday, friday]);
  expect(api.sources).toHaveBeenCalledTimes(2);

  await act(() => original().click());
  api.store.documents[0] = { id: "transcript", contentHash: "renamed speakers" };
  await show();
  expect(original().getAttribute("aria-expanded")).toBe("false");
  expect(api.sources).toHaveBeenCalledTimes(2);
});
