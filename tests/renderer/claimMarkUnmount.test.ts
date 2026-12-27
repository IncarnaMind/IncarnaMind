/**
 * Replacing an open sentence check mark while its card holds focus or pointer hover must not let
 * child unmount cleanups (such as RecordCiteResults clearing the source picker) arm a late peek
 * timer on the unmounted mark and close the newly opened replacement card (#3815).
 */
import { Editor, type JSONContent } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { ClaimChecks } from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";

const SENTENCE = "Revenue rose 8%; we think the deal is risky.";
const MIND_ID = "mind-1";

const makeCheck = (id: string): ClaimCheckAttributes => ({
  id,
  request: "req-1",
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
});

let root: Root | null = null;
let container: HTMLElement;
let editor: Editor | null = null;

beforeEach(() => {
  vi.useFakeTimers();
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
    "listConversations",
    "listUserQuestions",
    "listApprovalRequests",
    "listConsentRequests",
    "listRegisteredDataFlows",
    "listFileWriteRequests",
  ]);
  const bridge = new Proxy(
    { on: () => () => undefined },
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
  container = document.createElement("div", {});
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  editor?.destroy();
  editor = null;
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("unmounting an open ClaimMark (#3815)", () => {
  // protects=unmounting an open ClaimMark whose card holds focus or hover never arms a late peek timer that wipes a newly opened replacement card (#3815); fails_when=RecordCiteResults unmount cleanup calls hold on the unmounted ClaimMark and setPeekingClaim clears openClaim 120ms later
  test("does not close the replacement claim card 120ms after unmount", async () => {
    const { useAppStore } = await import("../../src/renderer/src/store");
    useAppStore.setState({
      settings: { language: "en", user: { personId: "person" }, device: {} },
    } as never);
    const { setOpenClaim, useChecks } = await import("../../src/renderer/src/checks");
    useChecks.setState({ openClaim: {}, peekingClaim: {}, focusClaim: {} });

    const content: JSONContent[] = [
      { type: "paragraph", content: [{ type: "text", text: SENTENCE }] },
    ];
    editor = new Editor({
      element: globalThis.document.createElement("div"),
      extensions: noteExtensions(),
      content: { type: "doc", content },
    });
    const doc = new Y.Doc();
    const markPath = "../../src/renderer/src/editor/ClaimCheckCard.tsx";
    const { ClaimMark }: { ClaimMark: ComponentType<Record<string, unknown>> } = await import(
      markPath
    );
    const ctxPath = "../../src/renderer/src/editor/mindContext.ts";
    const { MindIdContext } = await import(ctxPath);

    const makeClaim = (id: string) => {
      const check = makeCheck(id);
      return {
        check,
        reads: check,
        from: 0,
        to: SENTENCE.length,
        sentence: { from: 0, to: SENTENCE.length, text: SENTENCE },
        shown: { state: "supported" as const, reason: null },
      };
    };

    const renderMark = (id: string) =>
      createElement(
        MindIdContext.Provider,
        { value: MIND_ID },
        createElement(ClaimMark, {
          key: id,
          claim: makeClaim(id),
          editor,
          mindId: MIND_ID,
          doc,
          reveal: false,
          onRevealed: () => undefined,
          shown: true,
        }),
      );

    // Mount and open the first mark, then focus inside its card so askers holds "card-focus".
    setOpenClaim(MIND_ID, "menu-check");
    await act(() => root?.render(renderMark("menu-check")));
    const card = globalThis.document.querySelector('[data-testid="claim-card"]');
    expect(card).not.toBeNull();
    await act(() => {
      card?.dispatchEvent(new globalThis.Event("focusin", { bubbles: true }));
    });
    expect(useChecks.getState().peekingClaim[MIND_ID]).toBe("menu-check");

    // Swap to the replacement mark (unmounting menu-check while open), then open summary-check.
    await act(() => root?.render(renderMark("summary-check")));
    await act(() => {
      setOpenClaim(MIND_ID, "summary-check");
    });
    expect(useChecks.getState().openClaim[MIND_ID]).toBe("summary-check");

    // Advance past SHOW_MS (120ms) and HIDE_MS (200ms): the unmounted menu-check must not close summary-check.
    await act(() => {
      vi.advanceTimersByTime(350);
    });
    expect(useChecks.getState().openClaim[MIND_ID]).toBe("summary-check");
    expect(useChecks.getState().peekingClaim[MIND_ID]).not.toBe("menu-check");
    expect(globalThis.document.querySelector('[data-testid="claim-card"]')).not.toBeNull();
  });

  // protects=removing a peeking mark's sentence calls closePeekingClaim so Undo restoring the mark does not resurrect the peeking card (#3943); fails_when=MarginChecks leaves peekingClaim set when a mark unmounts from the list
  test("MarginChecks clears peekingClaim when a mark leaves the Note so Undo does not bring its card back", async () => {
    const { useAppStore } = await import("../../src/renderer/src/store");
    useAppStore.setState({
      settings: { language: "en", user: { personId: "person" }, device: {} },
      documents: [],
      groups: [],
    } as never);
    const { setPeekingClaim, useChecks } = await import("../../src/renderer/src/checks");
    useChecks.setState({ openClaim: {}, peekingClaim: {}, focusClaim: {} });

    const check: ClaimCheckAttributes = { ...makeCheck("peek-1"), state: "contradicted" };
    const docJson: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: SENTENCE,
              marks: [{ type: CLAIM_CHECK_MARK, attrs: check }],
            },
          ],
        },
      ],
    };
    const host = globalThis.document.createElement("div");
    host.className = "mind-column";
    host.getBoundingClientRect = () =>
      ({ top: 0, left: 0, right: 900, bottom: 500, width: 900, height: 500 }) as DOMRect;
    globalThis.document.body.append(host);
    const ed = new Editor({
      element: host,
      extensions: [...noteExtensions(), ClaimChecks],
      content: docJson,
    });
    editor = ed;
    // Stub non-zero layout geometry so MarginChecks measures marks in linkedom.
    ed.view.dom.getBoundingClientRect = () =>
      ({ top: 0, left: 0, right: 600, bottom: 400, width: 600, height: 400 }) as DOMRect;
    ed.view.coordsAtPos = () => ({ top: 10, bottom: 28, left: 10, right: 200 });
    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    const flushRaf = async () => {
      while (rafQueue.length > 0) {
        const next = rafQueue.shift();
        await act(() => {
          next?.(performance.now());
        });
      }
    };

    const doc = new Y.Doc();
    const marginPath = "../../src/renderer/src/editor/MarginChecks.tsx";
    const { MarginChecks }: { MarginChecks: ComponentType<Record<string, unknown>> } = await import(
      marginPath
    );
    const ctxPath = "../../src/renderer/src/editor/mindContext.ts";
    const { MindIdContext } = await import(ctxPath);
    const mind = {
      id: MIND_ID,
      title: "Note",
      folderId: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      doc,
    };

    await act(() =>
      root?.render(
        createElement(
          MindIdContext.Provider,
          { value: MIND_ID },
          createElement(MarginChecks, { editor: ed, mind, readOnly: false }),
        ),
      ),
    );
    await flushRaf();
    expect(globalThis.document.querySelector('[data-mark-key="peek-1"]')).not.toBeNull();

    // Peek the mark, then remove its sentence from the Note.
    await act(() => {
      setPeekingClaim(MIND_ID, "peek-1");
    });
    expect(useChecks.getState().peekingClaim[MIND_ID]).toBe("peek-1");

    await act(() => {
      editor?.commands.setContent({ type: "doc", content: [{ type: "paragraph" }] });
    });
    await flushRaf();
    expect(globalThis.document.querySelector('[data-mark-key="peek-1"]')).toBeNull();
    expect(useChecks.getState().peekingClaim[MIND_ID]).toBeUndefined();

    // Restoring the mark (as Undo does) must not reopen the cleared peeking card.
    await act(() => {
      editor?.commands.setContent(docJson);
    });
    await flushRaf();
    expect(useChecks.getState().peekingClaim[MIND_ID]).toBeUndefined();
    expect(globalThis.document.querySelector('[data-testid="claim-card"]')).toBeNull();
    await act(() => root?.unmount());
    root = null;
    ed.destroy();
    editor = null;
    host.remove();
  });

  // protects=OpenClaimPopover updates live offers (such as Accept change) when a tracked-change proposal lands on or leaves the open card's sentence (#3943); fails_when=useEditorState equalityFn ignores placeChange/correctionsFor changes and keeps a stale Accept button
  test("OpenClaimPopover updates Accept offer live when a proposal mark covers and leaves its sentence", async () => {
    const { useAppStore } = await import("../../src/renderer/src/store");
    useAppStore.setState({
      settings: { language: "en", user: { personId: "person" }, device: {} },
      documents: [],
      groups: [],
    } as never);
    const { setOpenClaim, useChecks } = await import("../../src/renderer/src/checks");
    useChecks.setState({ openClaim: {}, peekingClaim: {}, focusClaim: {} });

    const check: ClaimCheckAttributes = {
      ...makeCheck("offer-1"),
      state: "contradicted",
      change: { replace: "8%", with: "12%" },
    };
    const host = globalThis.document.createElement("div");
    host.className = "mind-column";
    host.getBoundingClientRect = () =>
      ({ top: 0, left: 0, right: 900, bottom: 500, width: 900, height: 500 }) as DOMRect;
    globalThis.document.body.append(host);
    const ed = new Editor({
      element: host,
      extensions: [...noteExtensions(), ClaimChecks],
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: SENTENCE,
                marks: [{ type: CLAIM_CHECK_MARK, attrs: check }],
              },
            ],
          },
        ],
      },
    });
    editor = ed;
    ed.view.dom.getBoundingClientRect = () =>
      ({ top: 0, left: 0, right: 600, bottom: 400, width: 600, height: 400 }) as DOMRect;
    ed.view.coordsAtPos = () => ({ top: 10, bottom: 28, left: 10, right: 200 });
    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    const flushRaf = async () => {
      while (rafQueue.length > 0) {
        const next = rafQueue.shift();
        await act(() => {
          next?.(performance.now());
        });
      }
    };

    const doc = new Y.Doc();
    const marginPath = "../../src/renderer/src/editor/MarginChecks.tsx";
    const { MarginChecks }: { MarginChecks: ComponentType<Record<string, unknown>> } = await import(
      marginPath
    );
    const ctxPath = "../../src/renderer/src/editor/mindContext.ts";
    const { MindIdContext } = await import(ctxPath);
    const mind = {
      id: MIND_ID,
      title: "Note",
      folderId: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      doc,
    };

    setOpenClaim(MIND_ID, "offer-1");
    await act(() =>
      root?.render(
        createElement(
          MindIdContext.Provider,
          { value: MIND_ID },
          createElement(MarginChecks, { editor: ed, mind, readOnly: false }),
        ),
      ),
    );
    await flushRaf();
    expect(globalThis.document.querySelector('[data-testid="claim-accept-change"]')).not.toBeNull();

    // Mark "8%" as under review via PROPOSAL_INSERT_MARK while the card stays open.
    const pctAt = 1 + SENTENCE.indexOf("8%");
    const proposalMark = editor.schema.marks[PROPOSAL_INSERT_MARK]?.create({ id: "prop-1" });
    expect(proposalMark).toBeTruthy();
    await act(() => {
      if (editor && proposalMark) {
        editor.view.dispatch(editor.state.tr.addMark(pctAt, pctAt + 2, proposalMark));
      }
    });
    expect(globalThis.document.querySelector('[data-testid="claim-accept-change"]')).toBeNull();

    // Removing the proposal mark restores the Accept offer live.
    await act(() => {
      if (editor && proposalMark) {
        editor.view.dispatch(editor.state.tr.removeMark(pctAt, pctAt + 2, proposalMark));
      }
    });
    expect(globalThis.document.querySelector('[data-testid="claim-accept-change"]')).not.toBeNull();
    await act(() => root?.unmount());
    root = null;
    ed.destroy();
    editor = null;
    host.remove();
  });

  // protects=#5175 (seed 833): when Undo or deletion shrinks the Note and removes an open card's mark before MarginChecks unmounts the popover, OpenClaimPopover closes cleanly instead of passing stale positions to doc.nodesBetween, and pressing a card button in that same moment does nothing; fails_when=claimNow falls back to the stale claim and crashes or edits other words
  test("shrinking the Note while a sentence's card is open closes the card without crashing and stale button clicks do nothing", async () => {
    const { useAppStore } = await import("../../src/renderer/src/store");
    useAppStore.setState({
      settings: { language: "en", user: { personId: "person" }, device: {} },
      documents: [],
      groups: [],
    } as never);
    const { setOpenClaim, useChecks } = await import("../../src/renderer/src/checks");
    useChecks.setState({ openClaim: {}, peekingClaim: {}, focusClaim: {} });

    const firstLine = "The harbour opens at six.";
    const secondLine = "The dredger returns on Monday with forty extra crew for the channel.";
    const check: ClaimCheckAttributes = {
      ...makeCheck("vanish-1"),
      text: secondLine,
      state: "contradicted",
      change: { replace: "forty", with: "fifty" },
    };
    const host = globalThis.document.createElement("div");
    host.className = "mind-column";
    host.getBoundingClientRect = () =>
      ({ top: 0, left: 0, right: 900, bottom: 500, width: 900, height: 500 }) as DOMRect;
    globalThis.document.body.append(host);
    const ed = new Editor({
      element: host,
      extensions: [...noteExtensions(), ClaimChecks],
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: firstLine }] },
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: secondLine,
                marks: [{ type: CLAIM_CHECK_MARK, attrs: check }],
              },
            ],
          },
        ],
      },
    });
    editor = ed;
    ed.view.dom.getBoundingClientRect = () =>
      ({ top: 0, left: 0, right: 600, bottom: 400, width: 600, height: 400 }) as DOMRect;
    ed.view.coordsAtPos = () => ({ top: 10, bottom: 28, left: 10, right: 200 });
    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    const flushRaf = async () => {
      while (rafQueue.length > 0) {
        const next = rafQueue.shift();
        await act(() => {
          next?.(performance.now());
        });
      }
    };

    const doc = new Y.Doc();
    const marginPath = "../../src/renderer/src/editor/MarginChecks.tsx";
    const { MarginChecks }: { MarginChecks: ComponentType<Record<string, unknown>> } = await import(
      marginPath
    );
    const ctxPath = "../../src/renderer/src/editor/mindContext.ts";
    const { MindIdContext } = await import(ctxPath);
    const mind = {
      id: MIND_ID,
      title: "Note",
      folderId: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      doc,
    };

    setOpenClaim(MIND_ID, "vanish-1");
    await act(() =>
      root?.render(
        createElement(
          MindIdContext.Provider,
          { value: MIND_ID },
          createElement(MarginChecks, { editor: ed, mind, readOnly: false }),
        ),
      ),
    );
    await flushRaf();
    const acceptButton = globalThis.document.querySelector<HTMLButtonElement>(
      '[data-testid="claim-accept-change"]',
    );
    expect(acceptButton).not.toBeNull();

    // Delete the second paragraph (shrinking doc below the open card's old range) and click the
    // card's Accept button in the same moment before MarginChecks' rAF unmounts the popover.
    const secondStart = ed.state.doc.child(0).nodeSize;
    await act(() => {
      ed.view.dispatch(ed.state.tr.delete(secondStart, ed.state.doc.content.size));
      acceptButton?.click();
    });

    expect(globalThis.document.querySelector('[data-testid="claim-card"]')).toBeNull();
    expect(ed.state.doc.textContent).toBe(firstLine);

    await flushRaf();
    await act(() => root?.unmount());
    root = null;
    ed.destroy();
    editor = null;
    host.remove();
  });

  // protects=#5175 (seed 833): deleting a mark and shrinking the doc mid-sentence (from < size < to) while a not-found card is open never crashes Fragment.nodesBetween with undefined.nodeSize, and clicking Remove in that same moment leaves the surviving text untouched; fails_when=claimNow returns stale positions past doc.content.size
  test("shrinking the Note mid-sentence while a not-found card is open closes without crashing nodesBetween", async () => {
    const { useAppStore } = await import("../../src/renderer/src/store");
    useAppStore.setState({
      settings: { language: "en", user: { personId: "person" }, device: {} },
      documents: [],
      groups: [],
    } as never);
    const { setOpenClaim, useChecks } = await import("../../src/renderer/src/checks");
    useChecks.setState({ openClaim: {}, peekingClaim: {}, focusClaim: {} });

    const firstLine = "The harbour opens at six.";
    const secondLine = "The north pier holds ninety crates and the south berth clears at noon.";
    const check: ClaimCheckAttributes = {
      ...makeCheck("mid-shrink-1"),
      text: secondLine,
      state: "unsupported",
      evidence: null,
      says: null,
    };
    const host = globalThis.document.createElement("div");
    host.className = "mind-column";
    host.getBoundingClientRect = () =>
      ({ top: 0, left: 0, right: 900, bottom: 500, width: 900, height: 500 }) as DOMRect;
    globalThis.document.body.append(host);
    const ed = new Editor({
      element: host,
      extensions: [...noteExtensions(), ClaimChecks],
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: firstLine }] },
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: secondLine,
                marks: [{ type: CLAIM_CHECK_MARK, attrs: check }],
              },
            ],
          },
        ],
      },
    });
    editor = ed;
    ed.view.dom.getBoundingClientRect = () =>
      ({ top: 0, left: 0, right: 600, bottom: 400, width: 600, height: 400 }) as DOMRect;
    ed.view.coordsAtPos = () => ({ top: 10, bottom: 28, left: 10, right: 200 });
    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    const flushRaf = async () => {
      while (rafQueue.length > 0) {
        const next = rafQueue.shift();
        await act(() => {
          next?.(performance.now());
        });
      }
    };

    const doc = new Y.Doc();
    const marginPath = "../../src/renderer/src/editor/MarginChecks.tsx";
    const { MarginChecks }: { MarginChecks: ComponentType<Record<string, unknown>> } = await import(
      marginPath
    );
    const ctxPath = "../../src/renderer/src/editor/mindContext.ts";
    const { MindIdContext } = await import(ctxPath);
    const mind = {
      id: MIND_ID,
      title: "Note",
      folderId: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      doc,
    };

    setOpenClaim(MIND_ID, "mid-shrink-1");
    await act(() =>
      root?.render(
        createElement(
          MindIdContext.Provider,
          { value: MIND_ID },
          createElement(MarginChecks, { editor: ed, mind, readOnly: false }),
        ),
      ),
    );
    await flushRaf();
    const keepButton = globalThis.document.querySelector<HTMLButtonElement>(
      '[data-testid="claim-keep"]',
    );
    expect(keepButton).not.toBeNull();

    // Replace the second paragraph with shorter unmarked text so old `from < doc.content.size < to`.
    const secondStart = ed.state.doc.child(0).nodeSize;
    const replacement = "Short line.";
    await act(() => {
      ed.view.dispatch(
        ed.state.tr.insertText(replacement, secondStart + 1, ed.state.doc.content.size - 1),
      );
      keepButton?.click();
    });

    expect(globalThis.document.querySelector('[data-testid="claim-card"]')).toBeNull();
    expect(ed.state.doc.textContent).toBe(`${firstLine}${replacement}`);

    await flushRaf();
    await act(() => root?.unmount());
    root = null;
    ed.destroy();
    editor = null;
    host.remove();
  });
});
