import type { EditorState } from "@tiptap/pm/state";
import { DOMParser } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentPairing, AskedSentence } from "../../src/core/api";
import type { askAgent } from "../../src/renderer/src/askYourAi";
import type { askInNote, NoteAsk, NoteAsked } from "../../src/renderer/src/ownAiInNote";

const recorded = vi.hoisted(() => [] as unknown[]);
const ask = vi.hoisted(() => vi.fn<typeof askInNote>());
const link = vi.hoisted(() => vi.fn<typeof askAgent>());
const heldHere = vi.hoisted(() => new Map<string, NoteAsked>());

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: () => () => undefined,
    recordUsage: (event: unknown) => {
      recorded.push(event);
      return Promise.resolve();
    },
  },
}));
vi.mock("../../src/renderer/src/ownAiInNote", async () => {
  const { create } = await import("zustand");
  return {
    askInNote: ask,
    heldAsked: (each: NoteAsk) => each.held.flatMap((turnId) => heldHere.get(turnId) ?? []),
    noteAskShownNow: () => true,
    setColumnOpen: vi.fn(),
    useNoteAsks: create(() => ({ byConversation: {}, pendingByPairing: {} })),
  };
});
vi.mock("../../src/renderer/src/askYourAi", () => ({ askAgent: link }));
vi.mock("../../src/renderer/src/handedFiles", () => ({ checksHandedFile: () => false }));
vi.mock("../../src/renderer/src/citationFormatting", () => ({ mindTextLanguageOf: () => "en" }));
vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: { getState: () => ({ reportError: vi.fn() }) },
}));

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
const view = page.defaultView;
for (const [name, value] of Object.entries({
  document: page,
  window: view,
  HTMLElement: view.HTMLElement,
  Node: view.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  vi.stubGlobal(name, value);
}

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { askToFix } = await import("../../src/renderer/src/askAboutNote");
const { setOpenClaim, setPeekingClaim, useChecks } = await import("../../src/renderer/src/checks");
const { CHECK_MARK_DWELL_MS, resetReadCheckMarks, useRecordCheckMarkDwell } = await import(
  "../../src/renderer/src/editor/checkMarkDwell"
);

function ClaimMarkDwellProbe({ place, markId }: { place: string; markId: string }) {
  const pinned = useChecks((store) => store.openClaim[place] === markId);
  const automaticOpen = useChecks((store) => store.openClaimAutomatic[place] === true);
  const peeking = useChecks((store) => store.peekingClaim[place] === markId);
  const open = pinned || peeking;
  useRecordCheckMarkDwell({
    markId,
    open,
    eligible: !(pinned && automaticOpen),
  });
  return null;
}

describe("renderer own-AI usage wiring (#4048)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    recorded.length = 0;
    ask.mockReset();
    link.mockReset();
    resetReadCheckMarks();
    useChecks.setState({
      openClaim: {},
      openClaimAutomatic: {},
      peekingClaim: {},
      focusClaim: {},
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("check_mark_opened waits two seconds, covers hover and click, and records once per mark in a session", async () => {
    const container = page.createElement("div", {});
    page.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(
          "div",
          null,
          createElement(ClaimMarkDwellProbe, { place: "mind-1", markId: "mark-a" }),
          createElement(ClaimMarkDwellProbe, { place: "mind-1", markId: "mark-b" }),
        ),
      );
    });
    try {
      // Hover (peek) closed just before 2 seconds sends nothing.
      await act(async () => setPeekingClaim("mind-1", "mark-a"));
      await act(async () => {
        vi.advanceTimersByTime(CHECK_MARK_DWELL_MS - 1);
      });
      expect(recorded).toEqual([]);
      await act(async () => setPeekingClaim("mind-1", null));
      await act(async () => {
        vi.advanceTimersByTime(5_000);
      });
      expect(recorded).toEqual([]);

      // Hover open for full 2 seconds sends once.
      await act(async () => setPeekingClaim("mind-1", "mark-a"));
      await act(async () => {
        vi.advanceTimersByTime(CHECK_MARK_DWELL_MS);
      });
      expect(recorded).toEqual([{ event: "check_mark_opened", fields: {} }]);

      // Closing and clicking the same mark again in the same session does not double-count.
      await act(async () => setPeekingClaim("mind-1", null));
      await act(async () => setOpenClaim("mind-1", "mark-a"));
      await act(async () => {
        vi.advanceTimersByTime(CHECK_MARK_DWELL_MS * 2);
      });
      expect(recorded).toHaveLength(1);

      // Clicking a second mark and dwelling 2 seconds sends once for that mark.
      await act(async () => setOpenClaim("mind-1", "mark-b"));
      await act(async () => {
        vi.advanceTimersByTime(CHECK_MARK_DWELL_MS);
      });
      expect(recorded).toHaveLength(2);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  test("check_mark_opened skips automatic opens (checkOpinion) and opinion cards", async () => {
    const container = page.createElement("div", {});
    page.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(createElement(ClaimMarkDwellProbe, { place: "mind-1", markId: "mark-auto" }));
    });
    try {
      // Automatic open (e.g. checkOpinion) does not count even after 5 seconds or card focus.
      await act(async () => setOpenClaim("mind-1", "mark-auto", { automatic: true }));
      await act(async () => setPeekingClaim("mind-1", "mark-auto"));
      await act(async () => {
        vi.advanceTimersByTime(5_000);
      });
      expect(recorded).toEqual([]);

      // Opening an opinion card (not a ClaimMark) through setOpenClaim sends nothing.
      await act(async () => setOpenClaim("mind-1", "opinion-only-id"));
      await act(async () => {
        vi.advanceTimersByTime(5_000);
      });
      expect(recorded).toEqual([]);

      // Explicitly clicking the mark later clears automatic and records after 2 seconds.
      await act(async () => setOpenClaim("mind-1", "mark-auto"));
      await act(async () => {
        vi.advanceTimersByTime(CHECK_MARK_DWELL_MS);
      });
      expect(recorded).toEqual([{ event: "check_mark_opened", fields: {} }]);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  test("askToFix starts an ask without recording check_fix_applied", async () => {
    const agent = { id: "pairing", name: "Claude Code" } as AgentPairing;
    const state = {} as EditorState;
    const sentence: AskedSentence = {
      sentence: "Fuel cost doubled over the year.",
      verdict: "contradicted",
      checkId: "check-fuel",
      quote: "Fuel cost £310,000 over the year.",
    };
    ask.mockResolvedValue("started");
    expect(await askToFix(agent, "mind-1", state, [sentence])).toBe(true);

    ask.mockResolvedValue("link");
    link.mockResolvedValue(true);
    expect(await askToFix(agent, "mind-1", state, [sentence])).toBe(true);

    expect(recorded).toEqual([]);
  });
});
