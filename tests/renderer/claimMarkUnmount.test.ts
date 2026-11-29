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
import type { ClaimCheckAttributes } from "../../src/core/api";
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
  document.documentElement.dataset.motion = "off";
  const window = document.defaultView;
  const lists = new Set([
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
    getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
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
});
