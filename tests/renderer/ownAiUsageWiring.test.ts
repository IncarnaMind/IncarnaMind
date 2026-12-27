import { Editor, type JSONContent } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  type AgentPairing,
  type AskedSentence,
  CITATION_NODE,
  type CitationAttributes,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  type ClaimCheckPart,
  type NoteRequestInput,
} from "../../src/core/api";
import { CitationNumbers } from "../../src/renderer/src/editor/citationNumbers";
import { ClaimChecks, shownClaims } from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";

const MIND_ID = "mind-1";
const SENTENCE = "The north quay holds 42 boats.";
const WIDEN_SENTENCE = "The north quay holds 42 boats and opens at nine.";
const TWO_PART_SENTENCE = "The north quay holds 42 boats, and the south quay holds 19 boats.";

const EVIDENCE: CitationAttributes = {
  passageId: "p-1",
  documentId: "doc-survey",
  documentName: "Harbour survey",
  contentHash: "hash-1",
  pageFrom: 1,
  pageTo: 1,
  location: null,
  quote: "The north quay holds 42 boats and opens at nine.",
  check: "found",
  checkReason: null,
};

const NARROW_CITATION: CitationAttributes = {
  ...EVIDENCE,
  quote: "The north quay holds 42 boats",
};

const MISSING_CITATION: CitationAttributes = {
  ...EVIDENCE,
  passageId: "p-old",
  quote: "Old missing quote",
  check: "not-found",
  checkReason: null,
};

const SOUTH_EVIDENCE: CitationAttributes = {
  passageId: "p-2",
  documentId: "doc-survey",
  documentName: "Harbour survey",
  contentHash: "hash-1",
  pageFrom: 2,
  pageTo: 2,
  location: null,
  quote: "The south quay holds 19 boats.",
  check: "found",
  checkReason: null,
};

const makeCheck = (
  id: string,
  overrides: Partial<ClaimCheckAttributes> = {},
): ClaimCheckAttributes => ({
  id,
  request: `req-${id}`,
  action: "check-against-documents",
  state: "supported",
  text: SENTENCE,
  evidence: null,
  says: null,
  unsupported: null,
  calculation: null,
  reason: null,
  detail: null,
  providerId: null,
  modelId: null,
  citedCaseUnchecked: false,
  citedCaseFound: false,
  scope: { folderId: null, widened: false },
  versions: [],
  excluded: [],
  checkedAt: "2026-11-14T00:00:00.000Z",
  ...overrides,
});

const recorded: unknown[] = [];
const askInNoteCalls: NoteRequestInput[] = [];
let agentsToAskReply: AgentPairing[] = [];
let runsHereReply: string[] = [];
let askInNoteReply: unknown = {
  kind: "started",
  conversationId: "conv-1",
  turnId: "turn-1",
  pairing: { id: "pairing-1", name: "Claude Code", client: "claude-code", propose: true },
};
let root: Root | null = null;
let container: HTMLElement;
let editor: Editor | null = null;
let doc: Y.Doc | null = null;

function installDom() {
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  Object.defineProperty(document, "styleSheets", { value: [] });
  Object.defineProperty(document, "fonts", {
    value: { addEventListener: () => {}, removeEventListener: () => {}, ready: Promise.resolve() },
  });
  Object.defineProperty(document, "getSelection", {
    configurable: true,
    value: () => ({
      rangeCount: 0,
      anchorNode: null,
      focusNode: null,
      anchorOffset: 0,
      focusOffset: 0,
      isCollapsed: true,
      removeAllRanges: () => {},
      addRange: () => {},
    }),
  });
  Object.defineProperty(document, "createRange", {
    configurable: true,
    value: () => ({
      setStart: () => {},
      setEnd: () => {},
      getClientRects: () => [],
      getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    }),
  });
  document.documentElement.dataset.motion = "off";
  const window = document.defaultView;
  const lists = new Set([
    "listUserQuestions",
    "listApprovalRequests",
    "listConsentRequests",
    "listRegisteredDataFlows",
    "listFileWriteRequests",
    "listConversations",
    "listNoteConversations",
  ]);
  const bridge = new Proxy(
    {
      on: () => () => undefined,
      recordUsage: (event: unknown) => {
        recorded.push(event);
        return Promise.resolve();
      },
      askInNote: (input: NoteRequestInput) => {
        askInNoteCalls.push(input);
        return Promise.resolve(askInNoteReply);
      },
      askAgent: () => Promise.resolve({ id: "agent-req-1" }),
      listAgentsToAsk: () => Promise.resolve(agentsToAskReply),
      ownAiRunsHere: () => Promise.resolve(runsHereReply),
    },
    {
      get: (each, name) =>
        name in each
          ? each[name as keyof typeof each]
          : lists.has(String(name))
            ? () => Promise.resolve([])
            : () => Promise.resolve(undefined),
    },
  );
  Object.assign(window, {
    incarnamind: bridge,
    incarnamindFiles: bridge,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    reportError: () => undefined,
  });
  window.HTMLElement.prototype.showPopover = function showPopover() {
    this.setAttribute("data-popover-open", "true");
  };
  window.HTMLElement.prototype.hidePopover = function hidePopover() {
    this.removeAttribute("data-popover-open");
  };
  window.HTMLElement.prototype.checkVisibility = () => true;
  const rawMatches = window.HTMLElement.prototype.matches;
  Object.defineProperty(window.HTMLElement.prototype, "matches", {
    configurable: true,
    value(this: HTMLElement, selector: string) {
      if (selector === ":popover-open") return this.hasAttribute("data-popover-open");
      if (selector === ":focus-visible") return false;
      return rawMatches.call(this, selector);
    },
  });
  const globals: Record<string, unknown> = {
    document,
    window,
    HTMLElement: window.HTMLElement,
    HTMLButtonElement: window.HTMLButtonElement,
    Element: window.Element,
    Event: window.Event,
    FocusEvent: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    getComputedStyle: () => ({
      fontStyle: "",
      fontWeight: "",
      fontSize: "",
      fontFamily: "",
      getPropertyValue: () => "12px",
    }),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
  return document;
}

installDom();

const { useAppStore } = await import("../../src/renderer/src/store");
const { askToFix } = await import("../../src/renderer/src/askAboutNote");
const { useReadAgentsToAsk } = await import("../../src/renderer/src/askYourAi");
const { setOpenClaim, setPeekingClaim, useChecks } = await import("../../src/renderer/src/checks");
const { resetReadCheckMarks } = await import("../../src/renderer/src/editor/checkMarkDwell");
const markPath = "../../src/renderer/src/editor/ClaimCheckCard.tsx";
const { ClaimMark }: { ClaimMark: ComponentType<Record<string, unknown>> } = await import(markPath);
const { MindIdContext } = await import("../../src/renderer/src/editor/mindContext");
const { useNotices } = await import("../../src/renderer/src/notices");
const { useNoteAsks } = await import("../../src/renderer/src/ownAiInNote");

function createEditor(paragraphContent: JSONContent[]) {
  const ed = new Editor({
    element: globalThis.document.createElement("div"),
    extensions: [...noteExtensions(), ClaimChecks, CitationNumbers],
    content: {
      type: "doc",
      content: [{ type: "paragraph", content: paragraphContent }],
    },
  });
  editor = ed;
  doc = new Y.Doc();
  return { ed, ydoc: doc };
}

function renderClaimMarks(ed: Editor, ydoc: Y.Doc, claims: ReturnType<typeof shownClaims>) {
  return createElement(
    MindIdContext.Provider,
    { value: MIND_ID },
    createElement(
      "div",
      null,
      ...claims.map((claim) =>
        createElement(ClaimMark, {
          key: claim.check.id,
          claim,
          editor: ed,
          mindId: MIND_ID,
          doc: ydoc,
          reveal: false,
          onRevealed: () => undefined,
          shown: true,
        }),
      ),
    ),
  );
}

describe("renderer own-AI usage wiring (#4048)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    recorded.length = 0;
    askInNoteCalls.length = 0;
    askInNoteReply = {
      kind: "started",
      conversationId: "conv-1",
      turnId: "turn-1",
      pairing: { id: "pairing-1", name: "Claude Code", client: "claude-code", propose: true },
    };
    resetReadCheckMarks();
    useAppStore.setState({
      status: { kind: "ready" },
      settings: { language: "en", user: { personId: "person" }, device: {} },
      documents: [],
      groups: [],
      chatProviders: [],
      minds: [{ id: MIND_ID, title: "Note", folderId: null }],
    } as never);
    useChecks.setState({
      openClaim: {},
      openClaimAutomatic: {},
      peekingClaim: {},
      focusClaim: {},
      running: {},
    });
    useNotices.setState({ errors: [], confirmation: null });
    useNoteAsks.setState({
      byConversation: {},
      pendingByPairing: {},
      endedByTurn: {},
      lastByMind: {},
    });
    container = globalThis.document.createElement("div", {});
    globalThis.document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(() => root?.unmount());
    root = null;
    editor?.destroy();
    editor = null;
    doc?.destroy();
    doc = null;
    container.remove();
    vi.useRealTimers();
  });

  test("real OpenClaimPopover waits 2,000 ms (not 1,999 ms), covers hover and click, and counts once per mark per session", async () => {
    const checkA = makeCheck("mark-a");
    const checkB = makeCheck("mark-b", { text: "The south quay holds 19 boats." });
    const { ed, ydoc } = createEditor([
      { type: "text", text: SENTENCE, marks: [{ type: CLAIM_CHECK_MARK, attrs: checkA }] },
      { type: "text", text: " " },
      {
        type: "text",
        text: "The south quay holds 19 boats.",
        marks: [{ type: CLAIM_CHECK_MARK, attrs: checkB }],
      },
    ]);
    const claims = shownClaims(ed.state);
    expect(claims).toHaveLength(2);

    await act(() => root?.render(renderClaimMarks(ed, ydoc, claims)));

    // Hover (peek) closed at 1,999 ms sends nothing.
    await act(() => setPeekingClaim(MIND_ID, "mark-a"));
    expect(globalThis.document.querySelector('[data-testid="claim-card"]')).not.toBeNull();
    await act(() => {
      vi.advanceTimersByTime(1_999);
    });
    expect(recorded).toEqual([]);
    await act(() => setPeekingClaim(MIND_ID, null));
    await act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(recorded).toEqual([]);

    // Hover open for 1,999 ms sends nothing; the 2,000th ms sends once.
    await act(() => setPeekingClaim(MIND_ID, "mark-a"));
    await act(() => {
      vi.advanceTimersByTime(1_999);
    });
    expect(recorded).toEqual([]);
    await act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(recorded).toEqual([{ event: "check_mark_opened", fields: {} }]);

    // Closing and clicking the same mark again in the same session does not double-count.
    await act(() => setPeekingClaim(MIND_ID, null));
    await act(() => setOpenClaim(MIND_ID, "mark-a"));
    await act(() => {
      vi.advanceTimersByTime(4_000);
    });
    expect(recorded).toHaveLength(1);

    // Clicking a second mark waits 2,000 ms and sends once for that mark.
    await act(() => setOpenClaim(MIND_ID, "mark-b"));
    await act(() => {
      vi.advanceTimersByTime(1_999);
    });
    expect(recorded).toHaveLength(1);
    await act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(recorded).toHaveLength(2);
  });

  test("real OpenClaimPopover skips automatic opens (checkOpinion) and opinion cards", async () => {
    const checkAuto = makeCheck("mark-auto");
    const { ed, ydoc } = createEditor([
      { type: "text", text: SENTENCE, marks: [{ type: CLAIM_CHECK_MARK, attrs: checkAuto }] },
    ]);
    await act(() => root?.render(renderClaimMarks(ed, ydoc, shownClaims(ed.state))));

    // Automatic open does not count even after 5 seconds or peeking.
    await act(() => setOpenClaim(MIND_ID, "mark-auto", { automatic: true }));
    await act(() => setPeekingClaim(MIND_ID, "mark-auto"));
    expect(globalThis.document.querySelector('[data-testid="claim-card"]')).not.toBeNull();
    await act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(recorded).toEqual([]);

    // Opening an opinion card (not a ClaimMark) through setOpenClaim sends nothing.
    await act(() => setOpenClaim(MIND_ID, "opinion-only-id"));
    await act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(recorded).toEqual([]);

    // Explicitly clicking the mark later clears automatic and records at 2,000 ms (not 1,999 ms).
    await act(() => setOpenClaim(MIND_ID, "mark-auto"));
    await act(() => {
      vi.advanceTimersByTime(1_999);
    });
    expect(recorded).toEqual([]);
    await act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(recorded).toEqual([{ event: "check_mark_opened", fields: {} }]);
  });

  test("real OpenClaimPopover citation actions record check_fix_applied (way: in_app) only when something is written", async () => {
    // 1. Add as Citation: stale click when already cited writes nothing -> 0 events; real add -> 1 event.
    const addCheck = makeCheck("add-1", { evidence: EVIDENCE });
    const { ed: addEd, ydoc: addDoc } = createEditor([
      { type: "text", text: SENTENCE, marks: [{ type: CLAIM_CHECK_MARK, attrs: addCheck }] },
    ]);
    await act(() => setOpenClaim(MIND_ID, "add-1"));
    await act(() => root?.render(renderClaimMarks(addEd, addDoc, shownClaims(addEd.state))));
    const addBtn = globalThis.document.querySelector<HTMLButtonElement>(
      '[data-testid="claim-add-citation"]',
    );
    expect(addBtn).not.toBeNull();

    // Insert the citation into the editor before clicking the button so addAsCitation returns false.
    await act(() => {
      const citationType = addEd.state.schema.nodes[CITATION_NODE];
      if (!citationType) throw new Error("Missing citation node");
      addEd.view.dispatch(addEd.state.tr.insert(SENTENCE.length, citationType.create(EVIDENCE)));
      addBtn?.click();
    });
    expect(recorded).toEqual([]);

    // Fresh uncited sentence: clicking Add as Citation writes the Citation and records once.
    await act(() => root?.unmount());
    addEd.destroy();
    addDoc.destroy();
    root = createRoot(container);
    const { ed: addFreshEd, ydoc: addFreshDoc } = createEditor([
      { type: "text", text: SENTENCE, marks: [{ type: CLAIM_CHECK_MARK, attrs: addCheck }] },
    ]);
    await act(() => setOpenClaim(MIND_ID, "add-1"));
    await act(() =>
      root?.render(renderClaimMarks(addFreshEd, addFreshDoc, shownClaims(addFreshEd.state))),
    );
    const freshAddBtn = globalThis.document.querySelector<HTMLButtonElement>(
      '[data-testid="claim-add-citation"]',
    );
    expect(freshAddBtn).not.toBeNull();
    await act(() => {
      freshAddBtn?.click();
    });
    expect(recorded).toEqual([{ event: "check_fix_applied", fields: { way: "in_app" } }]);

    // 2. Widen Citation: stale click when existing citation is gone -> 0 events; real widen -> 1 event.
    recorded.length = 0;
    await act(() => root?.unmount());
    addFreshEd.destroy();
    addFreshDoc.destroy();
    root = createRoot(container);
    const widenCheck = makeCheck("widen-1", { text: WIDEN_SENTENCE, evidence: EVIDENCE });
    const widenBody = WIDEN_SENTENCE.slice(0, -1);
    const { ed: widenEd, ydoc: widenDoc } = createEditor([
      {
        type: "text",
        text: widenBody,
        marks: [{ type: CLAIM_CHECK_MARK, attrs: widenCheck }],
      },
      { type: CITATION_NODE, attrs: NARROW_CITATION },
      { type: "text", text: ".", marks: [{ type: CLAIM_CHECK_MARK, attrs: widenCheck }] },
    ]);
    await act(() => setOpenClaim(MIND_ID, "widen-1"));
    await act(() => root?.render(renderClaimMarks(widenEd, widenDoc, shownClaims(widenEd.state))));
    const widenBtn = globalThis.document.querySelector<HTMLButtonElement>(
      '[data-testid="claim-widen-citation"]',
    );
    expect(widenBtn).not.toBeNull();
    // Delete the citation node before clicking the stale Widen button -> nowDecision is no longer widen.
    await act(() => {
      const citationPos = 1 + widenBody.length;
      widenEd.view.dispatch(widenEd.state.tr.delete(citationPos, citationPos + 1));
      widenBtn?.click();
    });
    expect(recorded).toEqual([]);

    await act(() => root?.unmount());
    widenEd.destroy();
    widenDoc.destroy();
    root = createRoot(container);
    const { ed: widenFreshEd, ydoc: widenFreshDoc } = createEditor([
      {
        type: "text",
        text: widenBody,
        marks: [{ type: CLAIM_CHECK_MARK, attrs: widenCheck }],
      },
      { type: CITATION_NODE, attrs: NARROW_CITATION },
      { type: "text", text: ".", marks: [{ type: CLAIM_CHECK_MARK, attrs: widenCheck }] },
    ]);
    await act(() => setOpenClaim(MIND_ID, "widen-1"));
    await act(() =>
      root?.render(renderClaimMarks(widenFreshEd, widenFreshDoc, shownClaims(widenFreshEd.state))),
    );
    const freshWidenBtn = globalThis.document.querySelector<HTMLButtonElement>(
      '[data-testid="claim-widen-citation"]',
    );
    expect(freshWidenBtn).not.toBeNull();
    await act(() => {
      freshWidenBtn?.click();
    });
    expect(recorded).toEqual([{ event: "check_fix_applied", fields: { way: "in_app" } }]);

    // 3. Replace Citation: stale click when broken citation is gone -> 0 events; real replace -> 1 event.
    recorded.length = 0;
    await act(() => root?.unmount());
    widenFreshEd.destroy();
    widenFreshDoc.destroy();
    root = createRoot(container);
    const replaceCheck = makeCheck("replace-1", { evidence: EVIDENCE });
    const { ed: replaceEd, ydoc: replaceDoc } = createEditor([
      {
        type: "text",
        text: "The north quay holds 42 boats",
        marks: [{ type: CLAIM_CHECK_MARK, attrs: replaceCheck }],
      },
      { type: CITATION_NODE, attrs: MISSING_CITATION },
      { type: "text", text: ".", marks: [{ type: CLAIM_CHECK_MARK, attrs: replaceCheck }] },
    ]);
    await act(() => setOpenClaim(MIND_ID, "replace-1"));
    await act(() =>
      root?.render(renderClaimMarks(replaceEd, replaceDoc, shownClaims(replaceEd.state))),
    );
    const replaceBtn = globalThis.document.querySelector<HTMLButtonElement>(
      '[data-testid="claim-replace-citation"]',
    );
    expect(replaceBtn).not.toBeNull();
    await act(() => {
      const citationPos = 1 + "The north quay holds 42 boats".length;
      replaceEd.view.dispatch(replaceEd.state.tr.delete(citationPos, citationPos + 1));
      replaceBtn?.click();
    });
    expect(recorded).toEqual([]);

    await act(() => root?.unmount());
    replaceEd.destroy();
    replaceDoc.destroy();
    root = createRoot(container);
    const { ed: replaceFreshEd, ydoc: replaceFreshDoc } = createEditor([
      {
        type: "text",
        text: "The north quay holds 42 boats",
        marks: [{ type: CLAIM_CHECK_MARK, attrs: replaceCheck }],
      },
      { type: CITATION_NODE, attrs: MISSING_CITATION },
      { type: "text", text: ".", marks: [{ type: CLAIM_CHECK_MARK, attrs: replaceCheck }] },
    ]);
    await act(() => setOpenClaim(MIND_ID, "replace-1"));
    await act(() =>
      root?.render(
        renderClaimMarks(replaceFreshEd, replaceFreshDoc, shownClaims(replaceFreshEd.state)),
      ),
    );
    const freshReplaceBtn = globalThis.document.querySelector<HTMLButtonElement>(
      '[data-testid="claim-replace-citation"]',
    );
    expect(freshReplaceBtn).not.toBeNull();
    await act(() => {
      freshReplaceBtn?.click();
    });
    expect(recorded).toEqual([{ event: "check_fix_applied", fields: { way: "in_app" } }]);

    // 4. Part Add as Citation: stale click after sentence changed ("changed") -> 0 events; real add -> 1 event.
    recorded.length = 0;
    await act(() => root?.unmount());
    replaceFreshEd.destroy();
    replaceFreshDoc.destroy();
    root = createRoot(container);
    const parts: ClaimCheckPart[] = [
      {
        kind: "fact",
        span: { start: 0, end: 29 },
        verdict: "supported",
        evidence: [EVIDENCE],
        says: null,
        unsupported: null,
        calculation: null,
        reason: null,
        detail: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        versions: [],
        excluded: [],
      },
      {
        kind: "fact",
        span: { start: 35, end: 64 },
        verdict: "supported",
        evidence: [SOUTH_EVIDENCE],
        says: null,
        unsupported: null,
        calculation: null,
        reason: null,
        detail: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        versions: [],
        excluded: [],
      },
    ];
    const partsCheck = makeCheck("parts-1", {
      text: TWO_PART_SENTENCE,
      evidence: EVIDENCE,
      parts,
    });
    const { ed: partsEd, ydoc: partsDoc } = createEditor([
      {
        type: "text",
        text: TWO_PART_SENTENCE,
        marks: [{ type: CLAIM_CHECK_MARK, attrs: partsCheck }],
      },
    ]);
    await act(() => setOpenClaim(MIND_ID, "parts-1"));
    await act(() => root?.render(renderClaimMarks(partsEd, partsDoc, shownClaims(partsEd.state))));
    const partAddBtn = globalThis.document.querySelector<HTMLButtonElement>(
      '[data-testid="claim-part-add-citation"]',
    );
    expect(partAddBtn).not.toBeNull();
    // Shorten the sentence inside its mark before clicking so addPartCitations returns "changed".
    await act(() => {
      partsEd.view.dispatch(partsEd.state.tr.insertText("Short.", 2, 1 + TWO_PART_SENTENCE.length));
      partAddBtn?.click();
    });
    expect(recorded).toEqual([]);
    expect(useNotices.getState().errors.length).toBeGreaterThan(0);

    await act(() => root?.unmount());
    partsEd.destroy();
    partsDoc.destroy();
    root = createRoot(container);
    const { ed: partsFreshEd, ydoc: partsFreshDoc } = createEditor([
      {
        type: "text",
        text: TWO_PART_SENTENCE,
        marks: [{ type: CLAIM_CHECK_MARK, attrs: partsCheck }],
      },
    ]);
    await act(() => setOpenClaim(MIND_ID, "parts-1"));
    await act(() =>
      root?.render(renderClaimMarks(partsFreshEd, partsFreshDoc, shownClaims(partsFreshEd.state))),
    );
    const freshPartAddBtn = globalThis.document.querySelector<HTMLButtonElement>(
      '[data-testid="claim-part-add-citation"]',
    );
    expect(freshPartAddBtn).not.toBeNull();
    // Clicking once writes the part citation ("added" -> 1 event); clicking the stale button again
    // when already cited returns "nothing" -> still 1 event.
    await act(() => {
      freshPartAddBtn?.click();
      freshPartAddBtn?.click();
    });
    expect(recorded).toEqual([{ event: "check_fix_applied", fields: { way: "in_app" } }]);
  });

  test("askToFix tags Note-conversation fix asks with fixAsk: true and never records check_fix_applied at ask time", async () => {
    const agent = {
      id: "pairing-1",
      name: "Claude Code",
      client: "claude-code",
      propose: true,
      folderIds: [],
    } as unknown as AgentPairing;
    agentsToAskReply = [agent];
    runsHereReply = ["claude-code"];
    useAppStore.setState({
      chatReadiness: { ready: false, reason: "no-provider" },
    } as never);
    function ReadAgents() {
      useReadAgentsToAsk(MIND_ID);
      return null;
    }
    await act(async () => {
      root?.render(createElement(ReadAgents));
      await Promise.resolve();
    });

    const { ed } = createEditor([{ type: "text", text: SENTENCE }]);
    const sentence: AskedSentence = {
      sentence: "Fuel cost doubled over the year.",
      verdict: "contradicted",
      checkId: "check-fuel",
      quote: "Fuel cost £310,000 over the year.",
    };

    expect(await askToFix(agent, MIND_ID, ed.state, [sentence])).toBe(true);
    expect(askInNoteCalls).toHaveLength(1);
    expect(askInNoteCalls[0]).toMatchObject({ mindId: MIND_ID, fixAsk: true });

    // Link fallback path also never records check_fix_applied at ask time.
    askInNoteReply = { kind: "link", pairing: agent };
    expect(await askToFix(agent, MIND_ID, ed.state, [sentence])).toBe(true);
    expect(recorded).toEqual([]);
  });
});
