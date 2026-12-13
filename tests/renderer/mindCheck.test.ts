import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ChatReadiness, CoreBridge, MindCheckPlan, RunEstimate } from "../../src/core/api";

const bridge = vi.hoisted(() => ({
  planMindCheck: vi.fn<CoreBridge["planMindCheck"]>(),
  planContradictionCheck: vi.fn<CoreBridge["planContradictionCheck"]>(),
  estimateRun: vi.fn<CoreBridge["estimateRun"]>(),
  checkMind: vi.fn<CoreBridge["checkMind"]>(),
  checkContradictions: vi.fn<CoreBridge["checkContradictions"]>(),
  checkSentences: vi.fn<CoreBridge["checkSentences"]>(),
  findMindClaims: vi.fn<CoreBridge["findMindClaims"]>(),
  holdMindCheck: vi.fn<CoreBridge["holdMindCheck"]>(),
  waitForCheckDocuments: vi.fn<CoreBridge["waitForCheckDocuments"]>(),
  cancelCheck: vi.fn<CoreBridge["cancelCheck"]>(),
  listAgentsToAsk: vi.fn<CoreBridge["listAgentsToAsk"]>(),
  askAgent: vi.fn<CoreBridge["askAgent"]>(),
  checkWithOwnAi: vi.fn<CoreBridge["checkWithOwnAi"]>(),
  checkItem: vi.fn<CoreBridge["checkItem"]>(),
  on: vi.fn<CoreBridge["on"]>(() => () => undefined),
}));
const running = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../../src/renderer/src/editWithAi", () => ({ noteBusy: vi.fn() }));
vi.mock("../../src/renderer/src/core", () => ({ core: bridge }));
const store = vi.hoisted(() => ({
  language: "en" as "en" | "zh-CN",
  chatReadiness: null as ChatReadiness | null,
}));

/** A question's estimate in the words its card shows, in the language the test runs in. */
async function estimateWords(estimate: RunEstimate | null | undefined): Promise<string[] | null> {
  if (!estimate) return null;
  const { estimateLine } = await import("../../src/renderer/src/cost");
  const { translate } = await import("../../src/shared/i18n");
  const language = store.language;
  return (
    estimateLine(estimate, (key, params) => translate(language, key, params), language)?.parts ??
    null
  );
}
vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: {
    getState: () => ({
      openMind: async () => {},
      settings: { language: store.language },
      chatReadiness: store.chatReadiness,
    }),
    subscribe: () => () => undefined,
  },
}));
vi.mock("../../src/renderer/src/checks", () => ({
  withCheckAll: (problem: { kind: string; chosen?: unknown }, checkAll: () => void) =>
    problem.kind === "no-documents" && problem.chosen ? { ...problem, checkAll } : problem,
  useChecks: { getState: () => ({ running: running.current }) },
  dismissCheckProblem: vi.fn(),
  setCheckCardOpen: vi.fn(),
  setCheckProblem: vi.fn(),
  setCheckRunning: vi.fn(),
  setCheckSmallModel: vi.fn(),
}));

vi.mock("../../src/renderer/src/layoutSlice", () => ({
  frontTabOfMind: () => ({ id: "tab" }),
  groupsMerged: () => false,
}));

// A Note is open, with one sentence to check that cites a Document: the contradiction watch has work.
const editor = { isDestroyed: false, state: {} };
vi.mock("../../src/renderer/src/editor/openEditors", () => ({
  mindEditor: () => editor,
  whenMindEditor: async () => editor,
}));
vi.mock("../../src/renderer/src/editor/proposalReview", () => ({
  editorDoc: () => ({ getMap: () => new Map() }),
}));
vi.mock("../../src/renderer/src/editor/healthCounts", () => ({
  sentencesToCheck: () => [
    {
      from: 1,
      to: 9,
      text: "A cited claim.",
      claim: null,
      citations: [{ attributes: {}, at: 3, pos: 9 }],
      blockId: "block-1",
      inTable: false,
      state: { kind: "to-check", fresh: true, why: "none" },
    },
  ],
}));
vi.mock("../../src/renderer/src/editor/opinionLocations", () => ({
  opinionSentenceRanges: () => [],
}));
vi.mock("../../src/renderer/src/editor/editSelection", () => ({
  selectionForEdit: () => ({
    from: { blockId: "block-1", offset: 0 },
    to: { blockId: "block-1", offset: 8 },
    text: "A cited claim.",
    range: { from: 1, to: 9 },
  }),
}));
vi.mock("../../src/renderer/src/modelInUse", () => ({ modelInUseOf: () => null }));

// The Note's last full watch, as the renderer reads it: a clean one unless a test says otherwise.
const watchRecord = vi.hoisted(() => ({
  current: null as null | { stop: { reason: string; resetsAt: string | null } | null },
}));
vi.mock("../../src/shared/contradictionWatch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/shared/contradictionWatch")>()),
  contradictionWatchOf: () => watchRecord.current,
}));

const plan: MindCheckPlan = {
  kind: "ready",
  sentences: 1,
  findsClaims: false,
  inFolder: true,
  model: null,
};
const estimate: RunEstimate = {
  billing: "per-token",
  providerId: "provider-1",
  calls: 2,
  tokens: 1000,
  cost: { amount: 1.4, currency: "USD" },
  cap: null,
  spentTowardCap: null,
  setAsideTowardCap: null,
};

/** A spending cap makes the price line show, so a Check asks. */
const askByCap = () =>
  bridge.estimateRun.mockResolvedValue({
    ...estimate,
    cap: { amount: 20, currency: "USD" },
    spentTowardCap: { amount: 1.25, currency: "USD" },
  });

/** A run below $1 with no cap: a Check runs at once. */
const belowThePrice = () =>
  bridge.estimateRun.mockResolvedValue({ ...estimate, cost: { amount: 0.4, currency: "USD" } });

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  bridge.planMindCheck.mockResolvedValue(plan);
  bridge.planContradictionCheck.mockResolvedValue({ kind: "no-folder" });
  bridge.estimateRun.mockResolvedValue(estimate);
  bridge.checkMind.mockResolvedValue({ kind: "cancelled" });
  bridge.holdMindCheck.mockResolvedValue(true);
  bridge.waitForCheckDocuments.mockResolvedValue(true);
  bridge.cancelCheck.mockResolvedValue(undefined);
  bridge.checkContradictions.mockResolvedValue({ kind: "cancelled" });
  bridge.listAgentsToAsk.mockResolvedValue([]);
  bridge.askAgent.mockResolvedValue({ kind: "opened" });
  // No command-line AI runs it in the background: each press asks by the link, as these tests say.
  bridge.checkWithOwnAi.mockResolvedValue({ kind: "link" });
  // With no model set up a Note's Check goes to the User's own AI, as the core decides (#4170).
  bridge.checkItem.mockImplementation(async ({ item, pairingId }) => {
    if (item.kind !== "note") throw new Error("Only a Note is checked here.");
    const start = await bridge.checkWithOwnAi(item.mindId, pairingId);
    return start.kind === "link"
      ? { kind: "ask", targetId: item.mindId }
      : { kind: "own-ai", targetId: item.mindId, start };
  });
  bridge.on.mockImplementation(() => () => undefined);
  watchRecord.current = { stop: null };
  running.current = {};
  store.language = "en";
  const { useMindCheck } = await import("../../src/renderer/src/mindCheck");
  useMindCheck.setState({ asking: {}, unchanged: {} });
});

describe("Asking before checking against Documents added since", () => {
  test.each([true, false])("the ask uses the planned scope (inFolder: %s)", async (inFolder) => {
    askByCap();
    bridge.planMindCheck.mockResolvedValue({ ...plan, inFolder });
    const { startMindCheck, useMindCheck, checkMind } = await import(
      "../../src/renderer/src/mindCheck"
    );
    await startMindCheck("mind", "added");
    expect(useMindCheck.getState().asking.mind).toMatchObject({ count: 1, inFolder });
    expect(bridge.checkMind).not.toHaveBeenCalled();
    await checkMind("mind", "added");
    expect(bridge.checkMind).toHaveBeenCalledOnce();
    expect(useMindCheck.getState().asking.mind).toBeUndefined();
  });

  test("a failed estimate still asks and sends no check until the User agrees", async () => {
    const error = new Error("Estimate unavailable");
    bridge.estimateRun.mockRejectedValue(error);
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { startMindCheck, useMindCheck, checkMind } = await import(
      "../../src/renderer/src/mindCheck"
    );
    await startMindCheck("mind", "added");
    expect(useMindCheck.getState().asking.mind).toMatchObject({
      count: 1,
      estimate: null,
      unestimated: true,
    });
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("mind"), error);
    expect(bridge.checkMind).not.toHaveBeenCalled();
    await checkMind("mind", "added");
    expect(bridge.checkMind).toHaveBeenCalledOnce();
  });

  test.each(["free", "plan"] as const)("a known %s model checks at once", async (billing) => {
    bridge.estimateRun.mockResolvedValue({ billing });
    const { startMindCheck, useMindCheck } = await import("../../src/renderer/src/mindCheck");
    await startMindCheck("mind", "added");
    expect(bridge.checkMind).toHaveBeenCalledOnce();
    expect(bridge.cancelCheck).toHaveBeenCalledOnce();
    expect(useMindCheck.getState().asking.mind).toBeUndefined();
  });
});

describe("Check this note", () => {
  const SINCE = "2026-10-02T14:20:00.000Z";
  const unchanged: MindCheckPlan = { kind: "unchanged", since: SINCE };

  test("a failed plan offers a retry that re-plans the same note", async () => {
    const error = new Error("The check could not be planned.");
    bridge.planMindCheck.mockRejectedValueOnce(error);
    belowThePrice();
    const { startCheckAsking } = await import("../../src/renderer/src/mindCheck");
    const { setCheckProblem } = await import("../../src/renderer/src/checks");
    await startCheckAsking("mind");
    const problem = vi.mocked(setCheckProblem).mock.calls.at(-1)?.[1];
    if (problem?.kind !== "failed" || !problem.retry)
      throw new Error("A failed check has no retry.");
    problem.retry();
    await vi.waitFor(() => expect(bridge.checkMind).toHaveBeenCalledOnce());
    expect(bridge.planMindCheck.mock.calls).toEqual([
      ["mind", "changed", false],
      ["mind", "changed", false],
    ]);
  });

  test("a failed plan's retry asks, as the Check it was started through", async () => {
    const error = new Error("The check could not be planned.");
    bridge.planMindCheck.mockRejectedValueOnce(error);
    const { startMindCheck, useMindCheck } = await import("../../src/renderer/src/mindCheck");
    const { setCheckProblem } = await import("../../src/renderer/src/checks");
    await startMindCheck("mind", "all");
    const problem = vi.mocked(setCheckProblem).mock.calls.at(-1)?.[1];
    if (problem?.kind !== "failed" || !problem.retry)
      throw new Error("A failed check has no retry.");
    problem.retry();
    await vi.waitFor(() => expect(useMindCheck.getState().asking.mind).toBeDefined());
    expect(bridge.checkMind).not.toHaveBeenCalled();
  });

  test("Check all Documents re-plans and asks, as the Check it was started through", async () => {
    const noDocuments: MindCheckPlan = {
      kind: "no-documents",
      folderId: "folder",
      chosen: {
        scope: { folderIds: ["folder"], tagIds: [], documentIds: [] },
        onlyLeftOut: false,
      },
    };
    bridge.planMindCheck.mockResolvedValueOnce(noDocuments);
    const { startMindCheck, useMindCheck } = await import("../../src/renderer/src/mindCheck");
    const { setCheckProblem } = await import("../../src/renderer/src/checks");
    await startMindCheck("mind", "all");
    const problem = vi.mocked(setCheckProblem).mock.calls.at(-1)?.[1];
    if (problem?.kind !== "no-documents" || !problem.checkAll)
      throw new Error("A Check with no Documents offers no check of all of them.");
    problem.checkAll();
    await vi.waitFor(() => expect(useMindCheck.getState().asking.mind).toBeDefined());
    expect(bridge.planMindCheck).toHaveBeenLastCalledWith("mind", "all", true);
    expect(bridge.checkMind).not.toHaveBeenCalled();
  });

  // protects=#2313: widening to all Documents is a new run, so it re-plans and asks when its price is over the line; fails_when=it spends across all Documents unpriced; no_claim=the below-the-line case.
  test("the one Check's Check all Documents re-plans and asks under the cap", async () => {
    const noDocuments: MindCheckPlan = {
      kind: "no-documents",
      folderId: "folder",
      chosen: {
        scope: { folderIds: ["folder"], tagIds: [], documentIds: [] },
        onlyLeftOut: false,
      },
    };
    bridge.planMindCheck.mockResolvedValueOnce(noDocuments);
    const { startCheckAsking, useMindCheck } = await import("../../src/renderer/src/mindCheck");
    const { setCheckProblem } = await import("../../src/renderer/src/checks");
    await startCheckAsking("mind");
    const problem = vi.mocked(setCheckProblem).mock.calls.at(-1)?.[1];
    if (problem?.kind !== "no-documents" || !problem.checkAll)
      throw new Error("A Check with no Documents offers no check of all of them.");
    problem.checkAll();
    await vi.waitFor(() => expect(useMindCheck.getState().asking.mind).toBeDefined());
    expect(bridge.planMindCheck).toHaveBeenLastCalledWith("mind", "changed", true);
    expect(bridge.checkMind).not.toHaveBeenCalled();
  });

  // protects=#2313: the same widening under the line runs at once; fails_when=it asks for a run too cheap to price; no_claim=the asking case above.
  test("the one Check's Check all Documents runs at once below the line", async () => {
    const noDocuments: MindCheckPlan = {
      kind: "no-documents",
      folderId: "folder",
      chosen: {
        scope: { folderIds: ["folder"], tagIds: [], documentIds: [] },
        onlyLeftOut: false,
      },
    };
    bridge.planMindCheck.mockResolvedValueOnce(noDocuments);
    belowThePrice();
    const { startCheckAsking } = await import("../../src/renderer/src/mindCheck");
    const { setCheckProblem } = await import("../../src/renderer/src/checks");
    await startCheckAsking("mind");
    const problem = vi.mocked(setCheckProblem).mock.calls.at(-1)?.[1];
    if (problem?.kind !== "no-documents" || !problem.checkAll)
      throw new Error("A Check with no Documents offers no check of all of them.");
    problem.checkAll();
    await vi.waitFor(() => expect(bridge.checkMind).toHaveBeenCalledOnce());
    expect(bridge.checkMind.mock.calls[0]?.[0]).toMatchObject({
      mindId: "mind",
      mode: "changed",
      allDocuments: true,
    });
  });

  // protects=#2313: a run below the line whose chosen scope held nothing offers Check all Documents that re-plans and asks at its own price; fails_when=it runs across all Documents from the old result or the old price; no_claim=the plan-time case above.
  test("a run whose chosen scope held nothing re-plans and asks when widened", async () => {
    bridge.checkMind.mockResolvedValueOnce({
      kind: "no-documents",
      folderId: "folder",
      chosen: {
        scope: { folderIds: ["folder"], tagIds: [], documentIds: [] },
        onlyLeftOut: false,
      },
    });
    bridge.estimateRun.mockResolvedValueOnce({
      ...estimate,
      cost: { amount: 0.4, currency: "USD" },
    });
    const { startCheckAsking, useMindCheck } = await import("../../src/renderer/src/mindCheck");
    const { setCheckProblem } = await import("../../src/renderer/src/checks");
    await startCheckAsking("mind");
    expect(bridge.checkMind).toHaveBeenCalledOnce();
    const problem = vi.mocked(setCheckProblem).mock.calls.at(-1)?.[1];
    if (problem?.kind !== "no-documents" || !problem.checkAll)
      throw new Error("A run with no Documents offers no check of all of them.");
    problem.checkAll();
    await vi.waitFor(() => expect(useMindCheck.getState().asking.mind).toBeDefined());
    expect(bridge.planMindCheck).toHaveBeenLastCalledWith("mind", "changed", true);
    expect(bridge.checkMind).toHaveBeenCalledOnce();
  });

  test("a whole-Note check whose model failed retries at once, without asking or planning", async () => {
    bridge.checkMind.mockResolvedValueOnce({
      kind: "failed",
      error: { kind: "provider", message: "Overloaded" },
    });
    const { checkMind, useMindCheck } = await import("../../src/renderer/src/mindCheck");
    const { setCheckProblem } = await import("../../src/renderer/src/checks");
    await checkMind("mind", "all");
    const problem = vi.mocked(setCheckProblem).mock.calls.at(-1)?.[1];
    if (problem?.kind !== "find-failed") throw new Error("No failure to retry.");
    problem.retry();
    await vi.waitFor(() => expect(bridge.checkMind).toHaveBeenCalledTimes(2));
    expect(bridge.planMindCheck).not.toHaveBeenCalled();
    expect(useMindCheck.getState().asking.mind).toBeUndefined();
  });

  test("a failed check retries its existing mode and scope", async () => {
    bridge.checkMind.mockRejectedValueOnce(new Error("The check stopped."));
    const { checkMind } = await import("../../src/renderer/src/mindCheck");
    const { setCheckProblem } = await import("../../src/renderer/src/checks");
    await checkMind("mind", "all", { allDocuments: true });
    const problem = vi.mocked(setCheckProblem).mock.calls.at(-1)?.[1];
    if (problem?.kind !== "failed" || !problem.retry)
      throw new Error("A failed check has no retry.");
    problem.retry();
    await vi.waitFor(() => expect(bridge.checkMind).toHaveBeenCalledTimes(2));
    expect(bridge.checkMind.mock.calls[1]?.[0]).toMatchObject({
      mindId: "mind",
      mode: "all",
      allDocuments: true,
    });
  });

  test("a failed check of chosen figures retries those figures, never the whole note", async () => {
    bridge.checkMind.mockRejectedValueOnce(new Error("The check stopped."));
    const { checkMind } = await import("../../src/renderer/src/mindCheck");
    const { setCheckProblem } = await import("../../src/renderer/src/checks");
    await checkMind("mind", "all", { figureIds: ["f1", "f2"] });
    const problem = vi.mocked(setCheckProblem).mock.calls.at(-1)?.[1];
    if (problem?.kind !== "failed" || !problem.retry)
      throw new Error("A failed check has no retry.");
    problem.retry();
    await vi.waitFor(() => expect(bridge.checkMind).toHaveBeenCalledTimes(2));
    expect(bridge.checkMind.mock.calls[1]?.[0]).toMatchObject({
      mindId: "mind",
      mode: "all",
      figureIds: ["f1", "f2"],
    });
  });

  test("a check of chosen figures whose model fails retries those figures without planning the note", async () => {
    bridge.checkMind.mockResolvedValueOnce({
      kind: "failed",
      error: { kind: "provider", message: "Overloaded" },
    });
    const { checkMind } = await import("../../src/renderer/src/mindCheck");
    const { setCheckProblem } = await import("../../src/renderer/src/checks");
    await checkMind("mind", "all", { figureIds: ["f1"] });
    const problem = vi.mocked(setCheckProblem).mock.calls.at(-1)?.[1];
    if (problem?.kind !== "find-failed") throw new Error("No failure to retry.");
    problem.retry();
    await vi.waitFor(() => expect(bridge.checkMind).toHaveBeenCalledTimes(2));
    expect(bridge.checkMind.mock.calls[1]?.[0]).toMatchObject({ figureIds: ["f1"] });
    expect(bridge.planMindCheck).not.toHaveBeenCalled();
  });

  test("when nothing changed it asks no model and opens the card on the line that says so", async () => {
    bridge.planMindCheck.mockResolvedValue(unchanged);
    const { startCheckAsking, useMindCheck } = await import("../../src/renderer/src/mindCheck");
    const { setCheckCardOpen, setCheckProblem, setCheckRunning } = await import(
      "../../src/renderer/src/checks"
    );
    await startCheckAsking("mind");
    expect(bridge.planMindCheck.mock.calls).toEqual([
      ["mind", "changed", false],
      ["mind", "added", false],
    ]);
    expect(bridge.findMindClaims).not.toHaveBeenCalled();
    expect(bridge.estimateRun).not.toHaveBeenCalled();
    expect(bridge.checkMind).not.toHaveBeenCalled();
    expect(bridge.checkSentences).not.toHaveBeenCalled();
    expect(setCheckRunning).not.toHaveBeenCalled();
    expect(setCheckProblem).not.toHaveBeenCalled();
    expect(useMindCheck.getState().unchanged.mind).toBe(true);
    expect(setCheckCardOpen).toHaveBeenCalledWith("tab", true);
    expect(bridge.cancelCheck).toHaveBeenCalledOnce();
  });

  test("with nothing changed but Documents added since, it checks those instead of saying nothing changed", async () => {
    bridge.planMindCheck.mockImplementation(async (_mind, mode) =>
      mode === "changed" ? unchanged : plan,
    );
    belowThePrice();
    const { startCheckAsking, useMindCheck } = await import("../../src/renderer/src/mindCheck");
    await startCheckAsking("mind");
    expect(useMindCheck.getState().unchanged.mind).toBeUndefined();
    expect(bridge.checkMind).toHaveBeenCalledWith(expect.objectContaining({ mode: "added" }));
    expect(useMindCheck.getState().asking.mind).toBeUndefined();
  });

  test("what changed is checked as before, and the line goes", async () => {
    belowThePrice();
    const { startCheckAsking, useMindCheck } = await import("../../src/renderer/src/mindCheck");
    useMindCheck.setState({ unchanged: { mind: true } });
    await startCheckAsking("mind");
    expect(bridge.planMindCheck.mock.calls).toEqual([["mind", "changed", false]]);
    expect(bridge.checkMind).toHaveBeenCalledWith(expect.objectContaining({ mode: "changed" }));
    expect(useMindCheck.getState().unchanged.mind).toBeUndefined();
    expect(bridge.cancelCheck).toHaveBeenCalledOnce();
  });

  // protects=a Check with nothing to check says so in the Note's card, opened, so a press again after a click elsewhere closed the card shows the line again; fails_when=it says nothing changed, or the line waits in a closed card
  test("a Note with no claim says so in its card, opened, not that nothing changed", async () => {
    bridge.planMindCheck.mockResolvedValue({ kind: "nothing" });
    const { startCheckAsking, useMindCheck } = await import("../../src/renderer/src/mindCheck");
    const { setCheckCardOpen, setCheckProblem } = await import("../../src/renderer/src/checks");
    await startCheckAsking("mind");
    expect(setCheckProblem).toHaveBeenCalledWith("mind", { kind: "no-claims" });
    expect(setCheckCardOpen).toHaveBeenLastCalledWith("tab", true);
    expect(useMindCheck.getState().unchanged.mind).toBeUndefined();
    expect(bridge.checkMind).not.toHaveBeenCalled();
  });

  test("the question's price covers the sentence and the cited sentence the watch adds", async () => {
    bridge.planMindCheck.mockResolvedValue({ ...plan, sentences: 1, findsClaims: true });
    bridge.planContradictionCheck.mockResolvedValue({ kind: "ready", claims: 4, model: null });
    const { startCheckAsking, useMindCheck } = await import("../../src/renderer/src/mindCheck");
    expect(await startCheckAsking("mind")).toMatchObject({ kind: "asked" });
    expect(bridge.estimateRun).toHaveBeenCalledWith({ items: 2, each: "check" });
    expect((await estimateWords(useMindCheck.getState().asking.mind?.estimate))?.[0]).toBe(
      "About $1.40",
    );
  });

  test("when the last full watch was complete, a small run of what changed watches only its own cited sentence", async () => {
    belowThePrice();
    bridge.planMindCheck.mockResolvedValue({ ...plan, sentences: 1 });
    bridge.planContradictionCheck.mockResolvedValue({ kind: "ready", claims: 4, model: null });
    bridge.checkMind.mockResolvedValue({
      kind: "checked",
      sentences: 1,
      checked: 1,
      smallModel: false,
      stop: null,
    });
    const { startCheckAsking, useMindCheck } = await import("../../src/renderer/src/mindCheck");
    await startCheckAsking("mind");
    expect(useMindCheck.getState().asking.mind).toBeUndefined();
    expect(bridge.checkMind).toHaveBeenCalledOnce();
    expect(bridge.checkSentences).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "contradiction-watch",
        from: { blockId: "block-1", offset: 0 },
        to: { blockId: "block-1", offset: 8 },
      }),
    );
    expect(bridge.checkContradictions).not.toHaveBeenCalled();
  });

  test("with no full watch recorded, the Check watches every cited sentence, as a check the User asked for does", async () => {
    watchRecord.current = null;
    belowThePrice();
    bridge.planMindCheck.mockResolvedValue({ ...plan, sentences: 1 });
    bridge.planContradictionCheck.mockResolvedValue({ kind: "ready", claims: 4, model: null });
    bridge.checkMind.mockResolvedValue({
      kind: "checked",
      sentences: 1,
      checked: 1,
      smallModel: false,
      stop: null,
    });
    const { startCheckAsking } = await import("../../src/renderer/src/mindCheck");
    await startCheckAsking("mind");
    expect(bridge.checkMind).toHaveBeenCalledOnce();
    // Every cited sentence, through the run that writes the record, and none scoped.
    expect(bridge.checkContradictions).toHaveBeenCalledOnce();
    expect(bridge.checkSentences).not.toHaveBeenCalled();
  });

  test("when the last full watch stopped at the cap, the Check watches every cited sentence again", async () => {
    watchRecord.current = { stop: { reason: "cost-cap", resetsAt: null } };
    belowThePrice();
    bridge.planMindCheck.mockResolvedValue({ ...plan, sentences: 1 });
    bridge.planContradictionCheck.mockResolvedValue({ kind: "ready", claims: 4, model: null });
    bridge.checkMind.mockResolvedValue({
      kind: "checked",
      sentences: 1,
      checked: 1,
      smallModel: false,
      stop: null,
    });
    const { startCheckAsking } = await import("../../src/renderer/src/mindCheck");
    await startCheckAsking("mind");
    expect(bridge.checkContradictions).toHaveBeenCalledOnce();
    expect(bridge.checkSentences).not.toHaveBeenCalled();
  });

  test("a model failure in the sentences stops the contradictions too", async () => {
    belowThePrice();
    bridge.planMindCheck.mockResolvedValue({ ...plan, findsClaims: true });
    bridge.planContradictionCheck.mockResolvedValue({ kind: "ready", claims: 2, model: null });
    bridge.checkMind.mockResolvedValue({
      kind: "failed",
      error: { kind: "provider", message: "no" },
    });
    const { startCheckAsking, confirmCheck } = await import("../../src/renderer/src/mindCheck");
    await startCheckAsking("mind");
    await confirmCheck("mind");
    expect(bridge.checkMind).toHaveBeenCalledOnce();
    expect(bridge.checkSentences).not.toHaveBeenCalled();
  });

  test("a claims check that throws stops the contradictions too", async () => {
    belowThePrice();
    bridge.planMindCheck.mockResolvedValue({ ...plan, findsClaims: true });
    bridge.planContradictionCheck.mockResolvedValue({ kind: "ready", claims: 2, model: null });
    bridge.checkMind.mockRejectedValue(new Error("no"));
    const { startCheckAsking, confirmCheck } = await import("../../src/renderer/src/mindCheck");
    await startCheckAsking("mind");
    await confirmCheck("mind");
    expect(bridge.checkMind).toHaveBeenCalledOnce();
    expect(bridge.checkSentences).not.toHaveBeenCalled();
  });

  test("a run stopped by the spending cap or a plan's limit stops the contradictions too", async () => {
    belowThePrice();
    bridge.planMindCheck.mockResolvedValue({ ...plan, findsClaims: true });
    bridge.planContradictionCheck.mockResolvedValue({ kind: "ready", claims: 2, model: null });
    bridge.checkMind.mockResolvedValue({
      kind: "checked",
      sentences: 1,
      checked: 0,
      smallModel: false,
      stop: { reason: "cost-cap" },
    });
    const { startCheckAsking, confirmCheck } = await import("../../src/renderer/src/mindCheck");
    await startCheckAsking("mind");
    await confirmCheck("mind");
    expect(bridge.checkMind).toHaveBeenCalledOnce();
    expect(bridge.checkSentences).not.toHaveBeenCalled();
    expect(bridge.checkContradictions).not.toHaveBeenCalled();
  });
});

describe("A Check another window runs or plans", () => {
  test("a Note another window keeps is refused before this window plans", async () => {
    bridge.holdMindCheck.mockResolvedValue(false);
    const { startCheckAsking } = await import("../../src/renderer/src/mindCheck");
    const { setCheckCardOpen, setCheckProblem } = await import("../../src/renderer/src/checks");

    expect(await startCheckAsking("mind")).toEqual({ kind: "running" });
    expect(bridge.planMindCheck).not.toHaveBeenCalled();
    expect(bridge.checkMind).not.toHaveBeenCalled();
    expect(setCheckProblem).toHaveBeenCalledWith("mind", { kind: "running" });
    expect(setCheckCardOpen).toHaveBeenCalledWith("tab", true);
  });

  // protects=a Check pressed while a check runs in the Note, such as one of what the assistant wrote, opens the card that shows it with Stop (#2830); fails_when=the press does nothing the User can see, or starts a second run; no_claim=what the card shows.
  test("a Check pressed while the Note's check runs opens its card and starts nothing", async () => {
    running.current.mind = { requestId: "write", action: "whole-mind" };
    const { startCheckAsking } = await import("../../src/renderer/src/mindCheck");
    const { setCheckCardOpen } = await import("../../src/renderer/src/checks");

    expect(await startCheckAsking("mind")).toEqual({ kind: "running" });
    expect(setCheckCardOpen).toHaveBeenCalledWith("tab", true);
    expect(bridge.holdMindCheck).not.toHaveBeenCalled();
    expect(bridge.checkMind).not.toHaveBeenCalled();
  });

  test("the core's running result is handed back, so a window's card never says Done", async () => {
    belowThePrice();
    bridge.checkMind.mockResolvedValue({ kind: "running" });
    const { startCheckAsking } = await import("../../src/renderer/src/mindCheck");

    expect(await startCheckAsking("mind")).toEqual({ kind: "running" });
    expect(bridge.holdMindCheck).toHaveBeenCalledOnce();
    expect(bridge.cancelCheck).toHaveBeenCalled();
  });

  // protects=a Check that finds this window already running one frees the Note and starts nothing; fails_when=its hold stays and every window says already checking; no_claim=what the other run was.
  test("a Check that finds a run already on frees its Note", async () => {
    bridge.planMindCheck.mockImplementation(async () => {
      running.current.mind = { requestId: "other", action: "whole-mind" };
      return plan;
    });
    const { startCheckAsking } = await import("../../src/renderer/src/mindCheck");

    expect(await startCheckAsking("mind")).toEqual({ kind: "running" });
    expect(bridge.cancelCheck).toHaveBeenCalled();
  });

  // protects=a core run that throws before taking the Note frees it, and the assistant's card is never Done; fails_when=the hold leaks or the card says Done; no_claim=what the core said.
  test("a Check whose core run throws frees its Note and is never Done", async () => {
    belowThePrice();
    bridge.checkMind.mockRejectedValue(new Error("The check couldn’t start."));
    const { checkFromAssistant, startCheckAsking } = await import(
      "../../src/renderer/src/mindCheck"
    );

    await expect(startCheckAsking("mind")).resolves.toMatchObject({ kind: "threw" });
    expect(bridge.cancelCheck).toHaveBeenCalled();
    await expect(checkFromAssistant("mind", false, true)).rejects.toThrow(
      "The check couldn’t start.",
    );
  });

  test("a question keeps the Note until the User answers: Check runs that request", async () => {
    askByCap();
    bridge.planMindCheck.mockResolvedValue({ ...plan, findsClaims: true });
    const { startMindCheck, confirmCheck, useMindCheck } = await import(
      "../../src/renderer/src/mindCheck"
    );

    expect(await startMindCheck("mind", "changed")).toMatchObject({ kind: "asked" });
    const asking = useMindCheck.getState().asking.mind;
    expect(asking?.requestId).toEqual(expect.any(String));
    expect(bridge.cancelCheck).not.toHaveBeenCalled();

    await confirmCheck("mind");
    expect(useMindCheck.getState().asking.mind).toBeUndefined();
    expect(bridge.checkMind).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: asking?.requestId }),
    );
  });

  // protects=the assistant's Check that asks says it waits for the User's OK on the Note, then its line follows the answer: Not now declines it, a click into the page keeps the same question, Check runs it to its result, and Esc, the badge's × or the Note closing close it, in English and Chinese (#2252); fails_when=the question changes before an answer, or an answer leaves it up; no_claim=what the run checks.
  test.each([
    {
      language: "en" as const,
      waiting: "The check starts when you confirm it on the note.",
      declined: "The check didn’t run: you chose Not now on the note.",
      closed: "The check didn’t run: the question on the note was closed.",
      estimate: ["About $1.40", "1K tokens", "$1.25 of $20.00 used this month"],
    },
    {
      language: "zh-CN" as const,
      waiting: "在笔记里确认后，核对才会开始。",
      declined: "核对未开始：你在笔记里选择了“暂不”。",
      closed: "核对未开始：笔记里的提问已关闭。",
      estimate: ["约 $1.40", "1000 token", "本月已用 $1.25，上限 $20.00"],
    },
  ])("the assistant's Check waits, then takes the answer ($language)", async (words) => {
    store.language = words.language;
    askByCap();
    bridge.planMindCheck.mockResolvedValue({ ...plan, findsClaims: true });
    const { cardClosed, checkFromAssistant, confirmCheck, dismissMindCheck, useMindCheck } =
      await import("../../src/renderer/src/mindCheck");
    const { translate } = await import("../../src/shared/i18n");
    expect(translate(words.language, "mindCheck.waitingForOk")).toBe(words.waiting);
    expect(translate(words.language, "mindCheck.declined")).toBe(words.declined);
    expect(translate(words.language, "mindCheck.closed")).toBe(words.closed);

    const declined = checkFromAssistant("mind", true, true);
    await vi.waitFor(() => expect(useMindCheck.getState().asking.mind).toBeDefined());
    expect(await estimateWords(useMindCheck.getState().asking.mind?.estimate)).toEqual(
      words.estimate,
    );
    expect(bridge.checkMind).not.toHaveBeenCalled();
    dismissMindCheck("mind");
    await expect(declined).rejects.toMatchObject({ wording: { key: "mindCheck.declined" } });

    bridge.checkMind.mockResolvedValue({
      kind: "checked",
      sentences: 1,
      checked: 1,
      smallModel: false,
      stop: null,
    });
    const checked = checkFromAssistant("mind", true, true);
    await vi.waitFor(() => expect(useMindCheck.getState().asking.mind).toBeDefined());
    cardClosed("mind", "outside");
    expect(await estimateWords(useMindCheck.getState().asking.mind?.estimate)).toEqual(
      words.estimate,
    );
    await confirmCheck("mind");
    await expect(checked).resolves.toBeUndefined();
    expect(bridge.checkMind).toHaveBeenCalledOnce();

    for (const how of ["escape", "toggle", "note"] as const) {
      const closed = checkFromAssistant("mind", true, true);
      await vi.waitFor(() => expect(useMindCheck.getState().asking.mind).toBeDefined());
      cardClosed("mind", how);
      await expect(closed).rejects.toMatchObject({ wording: { key: "mindCheck.closed" } });
    }
  });

  // protects=a question that gives way to another Check (a second request, Check every sentence again, a retry) settles as closed, never as Not now (#2252); fails_when=the card says the User chose Not now when they started another Check; no_claim=the new Check's own ask.
  test.each(["request", "every-sentence", "retry"] as const)(
    "a question giving way to another Check settles as closed (%s)",
    async (how) => {
      askByCap();
      bridge.planMindCheck.mockResolvedValue({ ...plan, findsClaims: true });
      const { checkFromAssistant, startMindCheck, checkMind, dismissMindCheck, useMindCheck } =
        await import("../../src/renderer/src/mindCheck");
      const first = checkFromAssistant("mind", true, true);
      await vi.waitFor(() => expect(useMindCheck.getState().asking.mind).toBeDefined());
      if (how === "request") {
        const second = checkFromAssistant("mind", true, true);
        await expect(first).rejects.toMatchObject({ wording: { key: "mindCheck.closed" } });
        await vi.waitFor(() => expect(useMindCheck.getState().asking.mind).toBeDefined());
        dismissMindCheck("mind");
        await expect(second).rejects.toMatchObject({ wording: { key: "mindCheck.declined" } });
        return;
      }
      if (how === "every-sentence") await startMindCheck("mind", "all");
      else await checkMind("mind", "changed");
      await expect(first).rejects.toMatchObject({ wording: { key: "mindCheck.closed" } });
      dismissMindCheck("mind");
    },
  );

  // protects=#2313: below $1 and without a spending cap the assistant's one Check runs at once; fails_when=it asks for a price it would not show; no_claim=the asking case above.
  test("below the price and the cap, the assistant's one Check runs at once", async () => {
    belowThePrice();
    bridge.planMindCheck.mockResolvedValue({ ...plan, findsClaims: true });
    bridge.checkMind.mockResolvedValue({
      kind: "checked",
      sentences: 1,
      checked: 1,
      smallModel: false,
      stop: null,
    });
    const { checkFromAssistant, useMindCheck } = await import("../../src/renderer/src/mindCheck");

    await expect(checkFromAssistant("mind")).resolves.toBeUndefined();
    expect(useMindCheck.getState().asking.mind).toBeUndefined();
    expect(bridge.checkMind).toHaveBeenCalledOnce();
  });

  // protects=a Check from the Note's Check button, ⌘K, Home or a line asks when its price is above $1 without a cap (#3794); fails_when=it spends at once with the price unseen; no_claim=the below-the-line case.
  test("a Check asks above $1 without a cap", async () => {
    bridge.estimateRun.mockResolvedValue({ ...estimate, cost: { amount: 1.5, currency: "USD" } });
    const { startCheckAsking, useMindCheck } = await import("../../src/renderer/src/mindCheck");

    expect(await startCheckAsking("mind")).toMatchObject({ kind: "asked" });
    expect((await estimateWords(useMindCheck.getState().asking.mind?.estimate))?.[0]).toBe(
      "About $1.50",
    );
    expect(bridge.checkMind).not.toHaveBeenCalled();
  });

  // protects=a Check from the Note's Check button, ⌘K, Home or a line runs at once below $1 without a cap (#3794); fails_when=it asks for a price it would not show; no_claim=the asking case above.
  test("a Check runs at once below $1 with no cap", async () => {
    belowThePrice();
    const { startCheckAsking, useMindCheck } = await import("../../src/renderer/src/mindCheck");

    await startCheckAsking("mind");
    expect(bridge.checkMind).toHaveBeenCalledOnce();
    expect(useMindCheck.getState().asking.mind).toBeUndefined();
  });

  // protects=#2313: a Check opened by the question still checks the Folder's other Documents after the User's OK, as its price included them; fails_when=confirmCheck drops the question's watch and only the claims are checked; no_claim=the claims' own check.
  test("the User's OK keeps the Folder check its price included", async () => {
    askByCap();
    bridge.planMindCheck.mockResolvedValue({ ...plan, findsClaims: true });
    bridge.planContradictionCheck.mockResolvedValue({ kind: "ready", claims: 4, model: null });
    watchRecord.current = { stop: { reason: "stopped", resetsAt: null } };
    bridge.checkMind.mockResolvedValue({
      kind: "checked",
      sentences: 1,
      checked: 1,
      smallModel: false,
      stop: null,
    });
    const { startCheckAsking, confirmCheck } = await import("../../src/renderer/src/mindCheck");

    expect(await startCheckAsking("mind")).toMatchObject({ kind: "asked" });
    await confirmCheck("mind");
    await vi.waitFor(() => expect(bridge.checkContradictions).toHaveBeenCalledOnce());
    expect(bridge.checkMind).toHaveBeenCalledOnce();
    expect(bridge.checkSentences).not.toHaveBeenCalled();
  });

  // protects=#2313: the couldn't-estimate line is literal in both languages; fails_when=one language's words drift; no_claim=the question's other lines.
  test.each(["en", "zh-CN"] as const)(
    "the couldn't-estimate line is literal in %s",
    async (language) => {
      const { translate } = await import("../../src/shared/i18n");
      expect(translate(language, "mindCheck.ask.unestimated")).toBe(
        language === "en" ? "The cost couldn’t be estimated" : "无法估算费用",
      );
    },
  );

  // protects=#3533: every way into a Note's Check (the Note's Check button and Home's next step, ⌘K's two Checks, the changed-since, the figures' and the assistant's write's) with no AI model set up leaves the one line that says so in the Note's card, opened as well when the line was already there, where the User's own AI is offered, asks no question about a price no run will have, asks the core to estimate nothing, and throws nothing; fails_when=a route asks to check, estimates, runs, ends with no line, or leaves the line in a closed card
  describe("with no AI model set up, every route into a Note's Check says so at once", () => {
    const routes: [
      string,
      (checks: typeof import("../../src/renderer/src/mindCheck")) => Promise<unknown>,
    ][] = [
      ["the Note's Check button, Home and ⌘K's Check", (checks) => checks.startCheckAsking("mind")],
      [
        "⌘K's Check as the assistant asks it",
        (checks) => checks.checkFromAssistant("mind", false, false),
      ],
      ["⌘K's Check every sentence", (checks) => checks.checkFromAssistant("mind", true, false)],
      ["Check every sentence again", (checks) => checks.startMindCheck("mind", "all")],
      [
        "Check all Documents",
        (checks) => checks.startMindCheck("mind", "changed", { allDocuments: true }),
      ],
      ["the changed sentences after Change to", (checks) => checks.startChangedCheckAsking("mind")],
      ["the figures chosen", (checks) => checks.startFigureCheckAsking("mind", ["figure-1"])],
      ["what the assistant wrote", (checks) => checks.startWriteCheckAsking("mind", ["block-1"])],
    ];
    test.each(routes)("%s", async (_route, press) => {
      store.chatReadiness = { ready: false, reason: "no-provider" };
      const { setCheckCardOpen, setCheckProblem } = await import("../../src/renderer/src/checks");
      const checks = await import("../../src/renderer/src/mindCheck");
      try {
        await press(checks);
        expect(vi.mocked(setCheckProblem).mock.calls.at(-1)).toEqual([
          "mind",
          { kind: "not-ready", readiness: { ready: false, reason: "no-provider" } },
        ]);
        expect(setCheckCardOpen).toHaveBeenLastCalledWith("tab", true);
        expect(checks.useMindCheck.getState().asking.mind).toBeUndefined();
        expect(bridge.estimateRun).not.toHaveBeenCalled();
        expect(bridge.checkMind).not.toHaveBeenCalled();
        expect(bridge.askAgent).not.toHaveBeenCalled();
      } finally {
        store.chatReadiness = null;
      }
    });

    // protects=#3587, #3794: with the User's own AI connected, one press of any way into a Note's Check asks it at once, the one the Ask pill asks (connected or used last); the Note's Check button says how that goes, so no card opens first and no second button waits to be pressed; fails_when=a route leaves "Ask {agent}" to press again, asks another AI or none, asks twice, sends a check of its own, or opens the card
    test.each(routes)(
      "%s, with the User's own AI connected, asks it at once",
      async (_route, press) => {
        store.chatReadiness = { ready: false, reason: "no-provider" };
        const agent = (id: string, name: string) => ({
          id,
          name,
          folderIds: [],
          client: null,
          propose: false,
          lastUsedAt: null,
          createdAt: "2026-11-21T09:00:00.000Z",
        });
        bridge.listAgentsToAsk.mockResolvedValue([
          agent("codex", "Codex"),
          agent("cc", "Claude Code"),
        ]);
        const { setCheckCardOpen, setCheckProblem } = await import("../../src/renderer/src/checks");
        const { useAgentAsked } = await import("../../src/renderer/src/askedAgent");
        useAgentAsked.setState({ byKey: {} });
        const checks = await import("../../src/renderer/src/mindCheck");
        try {
          await press(checks);
          expect(bridge.listAgentsToAsk).toHaveBeenCalledWith("mind");
          expect(bridge.askAgent.mock.calls).toEqual([
            [{ pairingId: "codex", mindId: "mind", ask: { kind: "check" } }],
          ]);
          expect(setCheckProblem).not.toHaveBeenCalled();
          expect(setCheckCardOpen).not.toHaveBeenCalledWith("tab", true);
          expect(useAgentAsked.getState().byKey["mind:mind"]).toMatchObject({
            agent: { id: "codex" },
            state: "asked",
            copied: false,
          });
          expect(bridge.estimateRun).not.toHaveBeenCalled();
          expect(bridge.checkMind).not.toHaveBeenCalled();
        } finally {
          store.chatReadiness = null;
        }
      },
    );
  });

  // protects=a question's hold is freed when its confirmed run throws before taking the Note; fails_when=the Note stays held until the window closes; no_claim=what the core said.
  test("a question confirmed whose run throws frees the Note it kept", async () => {
    askByCap();
    bridge.planMindCheck.mockResolvedValue({ ...plan, findsClaims: true });
    bridge.checkMind.mockRejectedValue(new Error("The run couldn’t start."));
    const { checkFromAssistant, confirmCheck, useMindCheck } = await import(
      "../../src/renderer/src/mindCheck"
    );

    const checked = checkFromAssistant("mind", true, true);
    checked.catch(() => undefined);
    await vi.waitFor(() => expect(useMindCheck.getState().asking.mind).toBeDefined());
    const requestId = useMindCheck.getState().asking.mind?.requestId;
    expect(requestId).toEqual(expect.any(String));
    await confirmCheck("mind");

    expect(bridge.cancelCheck).toHaveBeenCalledWith(requestId);
    await expect(checked).rejects.toThrow("The run couldn’t start.");
  });

  // protects=a question confirmed while another Check runs starts none and frees the Note the question kept; fails_when=the hold leaks or a run starts; no_claim=the other run.
  test("a question confirmed while this window runs a Check frees the Note it kept", async () => {
    askByCap();
    bridge.planMindCheck.mockResolvedValue({ ...plan, findsClaims: true });
    const { checkFromAssistant, confirmCheck, useMindCheck } = await import(
      "../../src/renderer/src/mindCheck"
    );

    const checked = checkFromAssistant("mind", true, true);
    checked.catch(() => undefined);
    await vi.waitFor(() => expect(useMindCheck.getState().asking.mind).toBeDefined());
    const requestId = useMindCheck.getState().asking.mind?.requestId;
    running.current.mind = { requestId: "other", action: "whole-mind" };
    await confirmCheck("mind");

    expect(bridge.checkMind).not.toHaveBeenCalled();
    expect(bridge.cancelCheck).toHaveBeenCalledWith(requestId);
    await expect(checked).rejects.toMatchObject({
      wording: { key: "mindCheck.alreadyChecking" },
    });
  });

  // protects=a stopped Check's card is never Done; fails_when=the card says Done after the User stopped it; no_claim=what the stopped run checked.
  test("a stopped Check ends the assistant's card as Stopped", async () => {
    belowThePrice();
    const { checkFromAssistant } = await import("../../src/renderer/src/mindCheck");

    await expect(checkFromAssistant("mind", false, true)).rejects.toMatchObject({
      wording: { key: "run.stopped.cancelled" },
    });
  });

  // protects=a plan with nothing to check is never Done; fails_when=the card says Done while nothing was checked; no_claim=what the plan found.
  test("a plan with nothing to check ends the assistant's card as nothing to check", async () => {
    bridge.planMindCheck.mockResolvedValue({ kind: "nothing" });
    const { checkFromAssistant } = await import("../../src/renderer/src/mindCheck");

    await expect(checkFromAssistant("mind", false, true)).rejects.toMatchObject({
      wording: { key: "mindCheck.nothingToCheck" },
    });
    expect(bridge.checkMind).not.toHaveBeenCalled();
  });

  // protects=a Check the User starts from ⌘K or a menu says how it went once, in the Note's card (#2831); fails_when=it also rejects, which the command runner shows again as a notice; no_claim=the card's words, which the spec reads in both languages.
  test("a Check from ⌘K with nothing to check says so in the Note's card alone", async () => {
    bridge.planMindCheck.mockResolvedValue({ kind: "nothing" });
    const { checkFromAssistant } = await import("../../src/renderer/src/mindCheck");
    const { setCheckProblem } = await import("../../src/renderer/src/checks");

    await expect(checkFromAssistant("mind")).resolves.toBeUndefined();
    expect(setCheckProblem).toHaveBeenCalledWith("mind", { kind: "no-claims" });
    expect(bridge.checkMind).not.toHaveBeenCalled();
  });

  // protects=Check every sentence again asked while this window checks the Note says it is already checking; fails_when=it starts a second Check or the card says Done; no_claim=the run already on.
  test("Check every sentence again says it is already checking while this window checks", async () => {
    running.current.mind = { requestId: "other", action: "whole-mind" };
    const { checkFromAssistant } = await import("../../src/renderer/src/mindCheck");

    await expect(checkFromAssistant("mind", true, true)).rejects.toMatchObject({
      wording: { key: "mindCheck.alreadyChecking" },
    });
    expect(bridge.holdMindCheck).not.toHaveBeenCalled();
    expect(bridge.checkMind).not.toHaveBeenCalled();
  });

  // protects=the Note a Check kept is freed only after its watch, never between the claims and the watch; fails_when=another window can start between the two parts; no_claim=what the watch checks.
  test("a Check frees its Note only after its watch ends", async () => {
    belowThePrice();
    bridge.planMindCheck.mockResolvedValue({ ...plan, findsClaims: true });
    bridge.planContradictionCheck.mockResolvedValue({ kind: "ready", claims: 4, model: null });
    bridge.checkMind.mockResolvedValue({
      kind: "checked",
      sentences: 1,
      checked: 1,
      smallModel: false,
      stop: null,
    });
    let release!: () => void;
    const watching = new Promise<{
      kind: "checked";
      sentences: number;
      checked: number;
      smallModel: boolean;
    }>((done) => {
      release = () => done({ kind: "checked", sentences: 1, checked: 1, smallModel: false });
    });
    bridge.checkSentences.mockReturnValueOnce(watching);
    const { checkFromAssistant, useMindCheck } = await import("../../src/renderer/src/mindCheck");

    const done = checkFromAssistant("mind");
    await vi.waitFor(() => expect(bridge.checkSentences).toHaveBeenCalled());
    const requestId = bridge.checkMind.mock.calls[0]?.[0]?.requestId;
    expect(useMindCheck.getState().asking.mind).toBeUndefined();
    expect(bridge.cancelCheck).not.toHaveBeenCalledWith(requestId);

    release();
    await expect(done).resolves.toBeUndefined();
    expect(bridge.cancelCheck).toHaveBeenCalledWith(requestId);
  });

  // protects=a throw after the claims still settles the answer, never a stuck "Running"; fails_when=the assistant waits forever or the Note stays held; no_claim=what the watch checks.
  test("a throw in the watch settles the assistant's reply and frees the Note", async () => {
    belowThePrice();
    bridge.planMindCheck.mockResolvedValue({ ...plan, findsClaims: true });
    bridge.planContradictionCheck.mockResolvedValue({ kind: "ready", claims: 4, model: null });
    bridge.checkMind.mockResolvedValue({
      kind: "checked",
      sentences: 1,
      checked: 1,
      smallModel: false,
      stop: null,
    });
    const { setCheckRunning } = await import("../../src/renderer/src/checks");
    vi.mocked(setCheckRunning)
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw new Error("The watch couldn’t start.");
      });
    const { checkFromAssistant, useMindCheck } = await import("../../src/renderer/src/mindCheck");

    const done = checkFromAssistant("mind", false, true);
    // Attached now: the run may throw before the assertions below yield to it.
    const failed = expect(done).rejects.toThrow("The watch couldn’t start.");
    await vi.waitFor(() => expect(bridge.checkMind).toHaveBeenCalled());
    const requestId = bridge.checkMind.mock.calls[0]?.[0]?.requestId;
    expect(useMindCheck.getState().asking.mind).toBeUndefined();
    await failed;
    const { setCheckProblem } = await import("../../src/renderer/src/checks");
    expect(setCheckProblem).toHaveBeenCalledWith(
      "mind",
      expect.objectContaining({ kind: "failed" }),
    );
    expect(bridge.cancelCheck).toHaveBeenCalledWith(requestId);
  });

  // protects=a plan that throws while the Note is held frees it; fails_when=the hold outlives a failed plan; no_claim=what the plan needed.
  test("a plan that throws frees the Note it held", async () => {
    bridge.planMindCheck.mockRejectedValue(new Error("The plan couldn’t be made."));
    const { checkFromAssistant, useMindCheck } = await import("../../src/renderer/src/mindCheck");

    await expect(checkFromAssistant("mind", false, true)).rejects.toThrow(
      "The plan couldn’t be made.",
    );
    expect(useMindCheck.getState().asking.mind).toBeUndefined();
    expect(bridge.cancelCheck).toHaveBeenCalled();
  });

  test("a Check whose model fails ends the assistant's card as the failure", async () => {
    belowThePrice();
    bridge.checkMind.mockResolvedValue({
      kind: "failed",
      error: { kind: "provider", message: "Overloaded" },
    });
    const { checkFromAssistant } = await import("../../src/renderer/src/mindCheck");

    await expect(checkFromAssistant("mind", false, true)).rejects.toThrow("Overloaded");
  });

  test("Not now frees the Note its question kept", async () => {
    bridge.planMindCheck.mockResolvedValue({ ...plan, findsClaims: true });
    const { dismissMindCheck, startMindCheck, useMindCheck } = await import(
      "../../src/renderer/src/mindCheck"
    );

    await startMindCheck("mind", "changed");
    const requestId = useMindCheck.getState().asking.mind?.requestId;
    dismissMindCheck("mind");

    expect(useMindCheck.getState().asking.mind).toBeUndefined();
    expect(bridge.cancelCheck).toHaveBeenCalledWith(requestId);
  });

  test("the assistant's Check says it is already checking, and a Check that runs does not", async () => {
    belowThePrice();
    const { checkFromAssistant } = await import("../../src/renderer/src/mindCheck");
    bridge.holdMindCheck.mockResolvedValue(false);
    await expect(checkFromAssistant("mind", false, true)).rejects.toMatchObject({
      wording: { key: "mindCheck.alreadyChecking" },
    });

    bridge.holdMindCheck.mockResolvedValue(true);
    bridge.checkMind.mockResolvedValue({
      kind: "checked",
      sentences: 1,
      checked: 1,
      smallModel: false,
      stop: null,
    });
    await expect(checkFromAssistant("mind", false, true)).resolves.toBeUndefined();
  });
});

describe("A Check pressed while its Documents are read (#3906)", () => {
  const reading: MindCheckPlan = { kind: "no-documents", folderId: null, unsearchable: "reading" };

  /** The running state as the Note's Check shows it, kept as the store keeps it. */
  async function keepRunning() {
    const { setCheckRunning } = await import("../../src/renderer/src/checks");
    vi.mocked(setCheckRunning).mockImplementation((mindId, value) => {
      if (value) running.current[mindId] = value;
      else delete running.current[mindId];
    });
    return vi.mocked(setCheckRunning);
  }

  /** A press whose wait for the Documents ends as the test says. */
  async function pressWhileReading() {
    const read = Promise.withResolvers<boolean>();
    bridge.waitForCheckDocuments.mockReturnValue(read.promise);
    const { startCheckAsking } = await import("../../src/renderer/src/mindCheck");
    const pressed = startCheckAsking("mind");
    await vi.waitFor(() => expect(bridge.waitForCheckDocuments).toHaveBeenCalledOnce());
    const [asked] = bridge.waitForCheckDocuments.mock.calls[0] ?? [];
    if (!asked) throw new Error("The Check didn't wait.");
    return { pressed, requestId: asked.requestId, read };
  }

  afterEach(async () => {
    const { setCheckRunning } = await import("../../src/renderer/src/checks");
    vi.mocked(setCheckRunning).mockReset();
    store.chatReadiness = null;
  });

  // protects=#3906 one press on a Note whose Documents are still being read shows the Note's running state with Stop while it waits, then runs the check itself once they are read, with no idle Check and no problem between; fails_when=the press says there are no Documents, needs a second press, or the Check goes idle before it runs
  test("waits in the Note's running state, then runs the check it was pressed for", async () => {
    belowThePrice();
    bridge.planMindCheck.mockResolvedValueOnce(reading).mockResolvedValue(plan);
    const shown = await keepRunning();
    const { setCheckProblem } = await import("../../src/renderer/src/checks");
    const { pressed, requestId, read } = await pressWhileReading();

    expect(running.current.mind).toEqual({ requestId, action: "reading" });
    expect(bridge.waitForCheckDocuments).toHaveBeenCalledWith({
      requestId,
      mindId: "mind",
      allDocuments: false,
    });
    expect(bridge.checkMind).not.toHaveBeenCalled();
    read.resolve(true);
    await pressed;
    expect(bridge.checkMind).toHaveBeenCalledWith(
      expect.objectContaining({ requestId, mindId: "mind", mode: "changed" }),
    );
    expect(shown.mock.calls.map(([, state]) => state?.action ?? null)).toEqual([
      "reading",
      "whole-mind",
      null,
    ]);
    expect(setCheckProblem).not.toHaveBeenCalled();
  });

  // protects=#3906 a Check with some Documents read and some still being read waits for the rest too; fails_when=it checks before they are read
  test("with some Documents read, it waits for the rest", async () => {
    belowThePrice();
    bridge.planMindCheck.mockResolvedValueOnce({ ...plan, reading: 2 }).mockResolvedValue(plan);
    await keepRunning();
    const { pressed, read } = await pressWhileReading();
    expect(bridge.checkMind).not.toHaveBeenCalled();
    read.resolve(true);
    await pressed;
    expect(bridge.checkMind).toHaveBeenCalledOnce();
  });

  // protects=#3906 Stop while the Check waits ends it: nothing runs or is asked, the Note's Check is idle and the Note is free; fails_when=a run starts after Stop, the running state stays, or the Note stays kept
  test("Stop while it waits runs nothing and frees the Note", async () => {
    bridge.planMindCheck.mockResolvedValue(reading);
    const shown = await keepRunning();
    const { pressed, requestId, read } = await pressWhileReading();
    read.resolve(false);

    expect(await pressed).toEqual({ kind: "cancelled" });
    expect(bridge.checkMind).not.toHaveBeenCalled();
    expect(bridge.checkWithOwnAi).not.toHaveBeenCalled();
    expect(shown.mock.calls.at(-1)).toEqual(["mind", null]);
    expect(running.current.mind).toBeUndefined();
    expect(bridge.cancelCheck).toHaveBeenCalledWith(requestId);
  });

  // protects=#3906 Stop pressed once the Documents are read, while the Check plans again or is estimated and has sent nothing yet, still ends it: no run, no ask of the User's own AI; fails_when=the Check runs or asks after Stop because its wait had already ended
  test.each([
    ["plans again", "in-app"],
    ["plans again", "own AI"],
    ["is estimated", "in-app"],
  ] as const)("Stop after the wait, while it %s, sends nothing (%s)", async (step, way) => {
    if (way === "own AI") store.chatReadiness = { ready: false, reason: "no-provider" };
    else belowThePrice();
    await keepRunning();
    const stopHere = Promise.withResolvers<void>();
    // What Stop leaves on a Check that sent nothing yet: no running state (stopCheck).
    const pressStop = () => {
      delete running.current.mind;
      stopHere.resolve();
    };
    bridge.planMindCheck.mockResolvedValueOnce(reading).mockImplementation(async () => {
      if (step === "plans again") pressStop();
      return plan;
    });
    const estimated = bridge.estimateRun.getMockImplementation();
    bridge.estimateRun.mockImplementation(async (input) => {
      if (step === "is estimated") pressStop();
      if (!estimated) throw new Error("No estimate set.");
      return estimated(input);
    });
    const { startCheckAsking } = await import("../../src/renderer/src/mindCheck");

    expect(await startCheckAsking("mind")).toEqual({ kind: "cancelled" });
    await stopHere.promise;
    expect(bridge.checkMind).not.toHaveBeenCalled();
    expect(bridge.checkWithOwnAi).not.toHaveBeenCalled();
    expect(running.current.mind).toBeUndefined();
  });

  // protects=#3906 a second press while the Check waits opens its card and starts nothing more: one wait, one run; fails_when=a second press holds, waits or runs again
  test("a second press while it waits opens the card and starts nothing", async () => {
    belowThePrice();
    bridge.planMindCheck.mockResolvedValueOnce(reading).mockResolvedValue(plan);
    await keepRunning();
    const { setCheckCardOpen } = await import("../../src/renderer/src/checks");
    const { startCheckAsking } = await import("../../src/renderer/src/mindCheck");
    const { pressed, read } = await pressWhileReading();

    expect(await startCheckAsking("mind")).toEqual({ kind: "running" });
    expect(setCheckCardOpen).toHaveBeenCalledWith("tab", true);
    read.resolve(true);
    await pressed;
    expect(bridge.holdMindCheck).toHaveBeenCalledOnce();
    expect(bridge.waitForCheckDocuments).toHaveBeenCalledOnce();
    expect(bridge.checkMind).toHaveBeenCalledOnce();
  });

  // protects=#3906 with no model set up, the wait ends in the User's own AI asked to check, which then says how its check goes, with the running state kept until it is asked; fails_when=the own AI is asked before the Documents are read, or the Check goes idle between
  test("with the User's own AI, asks it once the Documents are read", async () => {
    store.chatReadiness = { ready: false, reason: "no-provider" };
    bridge.planMindCheck.mockResolvedValueOnce(reading).mockResolvedValue(plan);
    bridge.checkWithOwnAi.mockResolvedValue({
      kind: "started",
      pairing: {
        id: "cc",
        name: "Claude Code",
        folderIds: [],
        client: "claude-code",
        propose: false,
        lastUsedAt: null,
        createdAt: "2026-11-21T09:00:00.000Z",
      },
    });
    const shown = await keepRunning();
    const { setCheckProblem } = await import("../../src/renderer/src/checks");
    const { pressed, read } = await pressWhileReading();
    expect(bridge.checkWithOwnAi).not.toHaveBeenCalled();

    read.resolve(true);
    await pressed;
    expect(bridge.checkWithOwnAi).toHaveBeenCalledWith("mind", undefined);
    const [askedAt] = bridge.checkWithOwnAi.mock.invocationCallOrder;
    expect(askedAt).toBeLessThan(shown.mock.invocationCallOrder.at(-1) ?? 0);
    expect(shown.mock.calls.at(-1)).toEqual(["mind", null]);
    expect(setCheckProblem).not.toHaveBeenCalled();
    expect(bridge.checkMind).not.toHaveBeenCalled();
  });

  // protects=#3906 a Check whose Documents are still not read after its wait, or couldn't be read, says so in the Note's card, in English and Chinese, never "add Documents first", with the running state gone so the line shows; fails_when=it says there are no Documents, or the line waits behind a running state
  test.each([
    [
      "reading",
      "Nothing to check against yet: the Documents are still being read.",
      "还没有可核对的文档：文档仍在读取中。",
    ],
    [
      "unreadable",
      "Nothing to check against: the Documents couldn’t be read.",
      "没有可核对的文档：无法读取这些文档。",
    ],
  ] as const)("ended with the Documents %s, says so", async (unsearchable, en, zh) => {
    const after: MindCheckPlan = { kind: "no-documents", folderId: null, unsearchable };
    bridge.planMindCheck.mockResolvedValueOnce(reading).mockResolvedValue(after);
    const shown = await keepRunning();
    const { setCheckProblem } = await import("../../src/renderer/src/checks");
    const { pressed, read } = await pressWhileReading();
    read.resolve(true);
    await pressed;

    expect(vi.mocked(setCheckProblem).mock.calls.at(-1)).toEqual(["mind", after]);
    const [problemAt] = vi.mocked(setCheckProblem).mock.invocationCallOrder;
    expect(shown.mock.invocationCallOrder.at(-1)).toBeLessThan(problemAt ?? 0);
    expect(running.current.mind).toBeUndefined();
    expect(bridge.checkMind).not.toHaveBeenCalled();
    const { translate } = await import("../../src/shared/i18n");
    expect(translate("en", `checks.problem.no-documents.${unsearchable}`)).toBe(en);
    expect(translate("zh-CN", `checks.problem.no-documents.${unsearchable}`)).toBe(zh);
  });

  // protects=#3906 a Library with no Documents at all keeps its words and waits for nothing; fails_when=the Check waits, or the words change
  test("an empty Library waits for nothing and keeps its words", async () => {
    const none: MindCheckPlan = { kind: "no-documents", folderId: null };
    bridge.planMindCheck.mockResolvedValue(none);
    const { setCheckProblem } = await import("../../src/renderer/src/checks");
    const { startCheckAsking } = await import("../../src/renderer/src/mindCheck");
    await startCheckAsking("mind");
    expect(bridge.waitForCheckDocuments).not.toHaveBeenCalled();
    expect(vi.mocked(setCheckProblem).mock.calls.at(-1)).toEqual(["mind", none]);
    const { translate } = await import("../../src/shared/i18n");
    expect(translate("en", "checks.problem.no-documents.all")).toBe(
      "Nothing to check against: add Documents first.",
    );
  });
});

describe("Check every sentence again", () => {
  test("on a model billed per token asks first with the estimate, and the line goes; agreed, it checks for real", async () => {
    const { startMindCheck, useMindCheck, checkMind } = await import(
      "../../src/renderer/src/mindCheck"
    );
    useMindCheck.setState({ unchanged: { mind: true } });
    await startMindCheck("mind", "all");
    expect(bridge.planMindCheck).toHaveBeenCalledWith("mind", "all", false);
    expect(bridge.checkMind).not.toHaveBeenCalled();
    expect(useMindCheck.getState().unchanged.mind).toBeUndefined();
    expect(useMindCheck.getState().asking.mind).toMatchObject({ mode: "all", count: 1 });
    await checkMind("mind", "all");
    expect(bridge.checkMind).toHaveBeenCalledWith(expect.objectContaining({ mode: "all" }));
    expect(bridge.checkContradictions).not.toHaveBeenCalled();
  });

  test.each(["free", "plan"] as const)("on a known %s model it checks at once", async (billing) => {
    bridge.estimateRun.mockResolvedValue({ billing });
    const { startMindCheck, useMindCheck } = await import("../../src/renderer/src/mindCheck");
    await startMindCheck("mind", "all");
    expect(bridge.checkMind).toHaveBeenCalledWith(expect.objectContaining({ mode: "all" }));
    expect(bridge.cancelCheck).toHaveBeenCalledOnce();
    expect(useMindCheck.getState().asking.mind).toBeUndefined();
  });
});

describe("The Figure schedule's Check", () => {
  // protects=#2313: a check of chosen figures asks above $1 like every other way in, its count the figures' sentences, in English and Chinese; fails_when=it spends at once with the price unseen; no_claim=the below-the-line case.
  test.each(["en", "zh-CN"] as const)(
    "the chosen figures' Check asks above $1 in %s",
    async (language) => {
      store.language = language;
      bridge.planMindCheck.mockResolvedValue({ ...plan, sentences: 3 });
      bridge.estimateRun.mockResolvedValue({ ...estimate, cost: { amount: 1.5, currency: "USD" } });
      const { startFigureCheckAsking, useMindCheck } = await import(
        "../../src/renderer/src/mindCheck"
      );

      expect(await startFigureCheckAsking("mind", ["f1", "f2"])).toMatchObject({
        kind: "asked",
      });
      const asking = useMindCheck.getState().asking.mind;
      expect((await estimateWords(asking?.estimate))?.[0]).toBe(
        language === "en" ? "About $1.50" : "约 $1.50",
      );
      expect(asking?.figureIds).toEqual(["f1", "f2"]);
      expect(bridge.planMindCheck).toHaveBeenLastCalledWith("mind", "all", false, ["f1", "f2"]);
      expect(bridge.estimateRun).toHaveBeenCalledWith({ items: 3, each: "check" });
      expect(bridge.checkMind).not.toHaveBeenCalled();
    },
  );

  // protects=#2313: the User's OK checks the figures the question named, never the whole Note; fails_when=the run drops them and checks everything; no_claim=the whole-Note question.
  test("the User's OK checks those figures, never the whole note", async () => {
    askByCap();
    bridge.planMindCheck.mockResolvedValue({ ...plan, sentences: 2 });
    bridge.checkMind.mockResolvedValue({
      kind: "checked",
      sentences: 2,
      checked: 2,
      smallModel: false,
      stop: null,
    });
    const { startFigureCheckAsking, confirmCheck } = await import(
      "../../src/renderer/src/mindCheck"
    );

    expect(await startFigureCheckAsking("mind", ["f1", "f2"])).toMatchObject({ kind: "asked" });
    await confirmCheck("mind");
    expect(bridge.checkMind).toHaveBeenCalledWith(
      expect.objectContaining({ mindId: "mind", mode: "all", figureIds: ["f1", "f2"] }),
    );
    expect(bridge.checkContradictions).not.toHaveBeenCalled();
  });

  // protects=#2313: below $1 and without a cap the chosen figures are checked at once, as every other way in runs; fails_when=it asks for a price it would not show; no_claim=the asking case above.
  test("the chosen figures' Check runs at once below $1", async () => {
    belowThePrice();
    const { startFigureCheckAsking, useMindCheck } = await import(
      "../../src/renderer/src/mindCheck"
    );

    await startFigureCheckAsking("mind", ["f1"]);
    expect(bridge.checkMind).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "all", figureIds: ["f1"] }),
    );
    expect(useMindCheck.getState().asking.mind).toBeUndefined();
  });

  // protects=#2313: a figure run whose confirmed start throws retries those figures, never the whole Note; fails_when=its Try again checks everything; no_claim=the figures it checks.
  test("a failed figure check retries those figures", async () => {
    askByCap();
    bridge.planMindCheck.mockResolvedValue({ ...plan, sentences: 1 });
    const { startFigureCheckAsking, confirmCheck } = await import(
      "../../src/renderer/src/mindCheck"
    );
    const { setCheckProblem, setCheckRunning } = await import("../../src/renderer/src/checks");
    vi.mocked(setCheckRunning).mockImplementationOnce(() => {
      throw new Error("The run couldn’t start.");
    });

    await startFigureCheckAsking("mind", ["f1"]);
    await confirmCheck("mind");
    const problem = vi.mocked(setCheckProblem).mock.calls.at(-1)?.[1];
    if (problem?.kind !== "failed" || !problem.retry)
      throw new Error("A failed check has no retry.");
    problem.retry();
    await vi.waitFor(() => expect(bridge.checkMind).toHaveBeenCalledOnce());
    expect(bridge.checkMind.mock.calls[0]?.[0]).toMatchObject({
      mode: "all",
      figureIds: ["f1"],
    });
  });

  // protects=#2313: a failed estimate asks with the couldn't-estimate line rather than spending unpriced; fails_when=it runs at once with no price; no_claim=the estimate it would show.
  test("the chosen figures' Check asks when its estimate fails", async () => {
    bridge.estimateRun.mockRejectedValue(new Error("Estimate unavailable"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { startFigureCheckAsking, useMindCheck } = await import(
      "../../src/renderer/src/mindCheck"
    );

    expect(await startFigureCheckAsking("mind", ["f1"])).toMatchObject({ kind: "asked" });
    expect(useMindCheck.getState().asking.mind).toMatchObject({
      count: 1,
      estimate: null,
      unestimated: true,
      figureIds: ["f1"],
    });
    expect(bridge.checkMind).not.toHaveBeenCalled();
  });
});

describe("Check all Documents after a figures Check", () => {
  const noDocuments: MindCheckPlan = {
    kind: "no-documents",
    folderId: "folder",
    chosen: {
      scope: { folderIds: ["folder"], tagIds: [], documentIds: [] },
      onlyLeftOut: false,
    },
  };

  // protects=#2313: a figures run whose scope held nothing widens to the same figures, never the whole Note; fails_when=it plans and checks every sentence instead; no_claim=the figures' own run.
  test("a figures run with no Documents keeps those figures when widened", async () => {
    belowThePrice();
    bridge.planMindCheck.mockResolvedValue({ ...plan, sentences: 1 });
    bridge.checkMind.mockResolvedValueOnce(noDocuments);
    const { startFigureCheckAsking } = await import("../../src/renderer/src/mindCheck");
    const { setCheckProblem } = await import("../../src/renderer/src/checks");

    await startFigureCheckAsking("mind", ["f1"]);
    const problem = vi.mocked(setCheckProblem).mock.calls.at(-1)?.[1];
    if (problem?.kind !== "no-documents" || !problem.checkAll)
      throw new Error("A run with no Documents offers no check of all of them.");
    problem.checkAll();
    await vi.waitFor(() => expect(bridge.checkMind).toHaveBeenCalledTimes(2));
    expect(bridge.planMindCheck).toHaveBeenLastCalledWith("mind", "all", true, ["f1"]);
    expect(bridge.checkMind.mock.calls[1]?.[0]).toMatchObject({
      mode: "all",
      allDocuments: true,
      figureIds: ["f1"],
    });
  });

  // protects=#2313: a figures plan with no Documents widens to the same figures too; fails_when=its Check all Documents plans every sentence in the Note; no_claim=the widened run above.
  test("a figures plan with no Documents keeps those figures when widened", async () => {
    belowThePrice();
    bridge.planMindCheck.mockResolvedValueOnce(noDocuments).mockResolvedValue({
      ...plan,
      sentences: 2,
    });
    const { startFigureCheckAsking } = await import("../../src/renderer/src/mindCheck");
    const { setCheckProblem } = await import("../../src/renderer/src/checks");

    await startFigureCheckAsking("mind", ["f1", "f2"]);
    expect(bridge.checkMind).not.toHaveBeenCalled();
    const problem = vi.mocked(setCheckProblem).mock.calls.at(-1)?.[1];
    if (problem?.kind !== "no-documents" || !problem.checkAll)
      throw new Error("A plan with no Documents offers no check of all of them.");
    problem.checkAll();
    await vi.waitFor(() => expect(bridge.checkMind).toHaveBeenCalledOnce());
    expect(bridge.planMindCheck).toHaveBeenLastCalledWith("mind", "all", true, ["f1", "f2"]);
    expect(bridge.checkMind.mock.calls[0]?.[0]).toMatchObject({
      mode: "all",
      allDocuments: true,
      figureIds: ["f1", "f2"],
    });
  });
});

describe("The re-check after a figure change", () => {
  // protects=#2313: the re-check asks above $1 and checks only what changed, with no Folder watch; fails_when=the one Check's Folder watch comes back on this path; no_claim=the run it prices.
  test("asks above $1, plans what changed, and carries no Folder watch", async () => {
    const { startChangedCheckAsking, useMindCheck, confirmCheck } = await import(
      "../../src/renderer/src/mindCheck"
    );
    bridge.planMindCheck.mockResolvedValue({ ...plan, sentences: 2 });
    bridge.checkMind.mockResolvedValue({
      kind: "checked",
      sentences: 2,
      checked: 2,
      smallModel: false,
      stop: null,
    });

    expect(await startChangedCheckAsking("mind")).toMatchObject({ kind: "asked" });
    expect(bridge.planMindCheck).toHaveBeenCalledWith("mind", "changed", false);
    expect(bridge.planContradictionCheck).not.toHaveBeenCalled();
    expect(useMindCheck.getState().asking.mind).toMatchObject({
      mode: "changed",
      count: 2,
      watch: null,
    });
    await confirmCheck("mind");
    expect(bridge.checkMind).toHaveBeenCalledWith(
      expect.objectContaining({ mindId: "mind", mode: "changed", allDocuments: false }),
    );
    expect(bridge.checkContradictions).not.toHaveBeenCalled();
    expect(bridge.checkSentences).not.toHaveBeenCalled();
  });

  // protects=#2313: below $1 and without a cap the re-check runs at once, as every other way in runs; fails_when=it asks for a price it would not show; no_claim=the asking case above.
  test("runs at once below $1", async () => {
    belowThePrice();
    const { startChangedCheckAsking, useMindCheck } = await import(
      "../../src/renderer/src/mindCheck"
    );

    await startChangedCheckAsking("mind");
    expect(bridge.checkMind).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "changed", allDocuments: false }),
    );
    expect(useMindCheck.getState().asking.mind).toBeUndefined();
  });

  // protects=#2313: a failed estimate asks with the couldn't-estimate line rather than spending unpriced; fails_when=it runs at once with no price; no_claim=the estimate it would show.
  test("asks when its estimate fails", async () => {
    bridge.estimateRun.mockRejectedValue(new Error("Estimate unavailable"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { startChangedCheckAsking, useMindCheck } = await import(
      "../../src/renderer/src/mindCheck"
    );

    expect(await startChangedCheckAsking("mind")).toMatchObject({ kind: "asked" });
    expect(useMindCheck.getState().asking.mind).toMatchObject({ unestimated: true, watch: null });
    expect(bridge.checkMind).not.toHaveBeenCalled();
  });

  // protects=stopping a held Check from Window B while Window A awaits estimateRun (cheap auto-start or priced question) or planning cancels cleanly so nothing runs and neither window shows running (#3937); fails_when=checkMind runs or a price question opens after Window B stopped the held Check
  test("does not run or open a price question when another window stops the held Check during estimate or planning", async () => {
    const { endOwnedCheckHold, isCheckHoldOwned } = await import(
      "../../src/renderer/src/checkHoldSync"
    );
    const { startCheckAsking, useMindCheck } = await import("../../src/renderer/src/mindCheck");

    // Case 1: B stops while A awaits a cheap estimate that would otherwise auto-start checkMind.
    let heldRequestId = "";
    bridge.holdMindCheck.mockImplementation(async ({ requestId }) => {
      heldRequestId = requestId;
      return true;
    });
    const cheapEstimate = Promise.withResolvers<RunEstimate>();
    bridge.estimateRun.mockReturnValueOnce(cheapEstimate.promise);

    const startedCheap = startCheckAsking("mind");
    await vi.waitFor(() => expect(bridge.estimateRun).toHaveBeenCalledTimes(1));
    expect(isCheckHoldOwned(heldRequestId)).toBe(true);

    // Window B stops the Check -> core ends the held request.
    expect(endOwnedCheckHold("mind", heldRequestId)).toBe(true);
    expect(isCheckHoldOwned(heldRequestId)).toBe(false);

    cheapEstimate.resolve({
      ...estimate,
      cost: { amount: 0.4, currency: "USD" },
    });
    expect(await startedCheap).toEqual({ kind: "cancelled" });
    expect(bridge.checkMind).not.toHaveBeenCalled();
    expect(useMindCheck.getState().asking.mind).toBeUndefined();
    expect(running.current.mind).toBeUndefined();

    // Case 2: B stops while A awaits a priced estimate that would otherwise open the price question.
    const pricedEstimate = Promise.withResolvers<RunEstimate>();
    bridge.estimateRun.mockReturnValueOnce(pricedEstimate.promise);

    const startedPriced = startCheckAsking("mind");
    await vi.waitFor(() => expect(bridge.estimateRun).toHaveBeenCalledTimes(2));
    expect(endOwnedCheckHold("mind", heldRequestId)).toBe(true);

    pricedEstimate.resolve(estimate);
    expect(await startedPriced).toEqual({ kind: "cancelled" });
    expect(bridge.checkMind).not.toHaveBeenCalled();
    expect(useMindCheck.getState().asking.mind).toBeUndefined();
    expect(running.current.mind).toBeUndefined();

    // Case 3: B stops while A awaits planMindCheck -> estimateRun and checkMind never run.
    heldRequestId = "";
    const delayedPlan = Promise.withResolvers<MindCheckPlan>();
    bridge.planMindCheck.mockReturnValueOnce(delayedPlan.promise);
    const startedPlan = startCheckAsking("mind");
    await vi.waitFor(() => expect(heldRequestId).not.toBe(""));
    const planningId = heldRequestId;
    expect(endOwnedCheckHold("mind", planningId)).toBe(true);
    delayedPlan.resolve(plan);
    expect(await startedPlan).toEqual({ kind: "cancelled" });
    expect(bridge.estimateRun).toHaveBeenCalledTimes(2);
    expect(bridge.checkMind).not.toHaveBeenCalled();
    expect(useMindCheck.getState().asking.mind).toBeUndefined();
  });
});
