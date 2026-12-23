/** A checked total's card says what the rows above it add to, and what the total says (#2994). */
import { Editor, type JSONContent } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CheckedSum, ClaimCheckAttributes } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";

const CASES = [
  {
    language: "en",
    sentence: "Total 400",
    differs: "The rows above add to 410; the total says 400",
    agrees: "The rows above add to 400",
    inColumns: ["Q1: The rows above add to 410; the total says 400"],
  },
  {
    language: "zh-CN",
    sentence: "合计 400",
    differs: "上面各行相加为 410，合计写的是 400",
    agrees: "上面各行相加为 400",
    inColumns: ["Q1：上面各行相加为 410，合计写的是 400"],
  },
] as const;

function checkOf(sentence: string, sums: CheckedSum[] | undefined): ClaimCheckAttributes {
  return {
    id: "check",
    request: "request",
    action: "check-against-documents",
    state: "supported",
    text: sentence,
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
    checkedAt: "2026-12-22T00:00:00.000Z",
    ...(sums && { sums }),
  };
}

let root: Root | null = null;
let container: HTMLElement;
let editor: Editor | null = null;

beforeEach(() => {
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  Object.defineProperty(document, "styleSheets", { value: [] });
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
  Object.assign(window, { incarnamind: bridge, incarnamindFiles: bridge });
  const globals: Record<string, unknown> = {
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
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
  vi.unstubAllGlobals();
});

async function card(
  language: string,
  sentence: string,
  sums: CheckedSum[] | undefined,
  state: "supported" | "needs-recheck" = "supported",
) {
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({ settings: { language, user: { personId: "person" } } } as never);
  const content: JSONContent[] = [
    { type: "paragraph", content: [{ type: "text", text: sentence }] },
  ];
  editor = new Editor({
    element: globalThis.document.createElement("div"),
    extensions: noteExtensions(),
    content: { type: "doc", content },
  });
  const check = checkOf(sentence, sums);
  const claim = {
    check,
    reads: check,
    from: 0,
    to: sentence.length,
    sentence: { from: 0, to: sentence.length, text: sentence },
    shown: { state },
  };
  const noop = () => undefined;
  // Loaded by path, as the other component tests are: the node typecheck reads no JSX.
  const cardPath = "../../src/renderer/src/editor/ClaimCheckCard.tsx";
  const { ClaimCard }: { ClaimCard: ComponentType<Record<string, unknown>> } = await import(
    cardPath
  );
  await act(() =>
    root?.render(
      createElement(ClaimCard, {
        rootRef: { current: null },
        claim,
        heading: "Supported",
        onSourcePickerChange: noop,
        checking: false,
        verified: null,
        cited: [],
        fixes: false,
        notFound: false,
        keep: false,
        corrections: [],
        editor,
        decision: { kind: "none" },
        added: 0,
        onAdd: noop,
        onWiden: noop,
        onReplace: noop,
        partCitations: { claim, onAdd: noop, onWiden: noop, onReplace: noop },
        onCheckAgain: noop,
        onCheckPart: noop,
        onUseWording: noop,
        onOpen: noop,
        onFix: noop,
        onFindSources: noop,
        onSearchWeb: noop,
        onRemove: noop,
        onCut: noop,
        onCutSentence: noop,
        onKeep: noop,
        onCorrect: noop,
        use: false,
        onUse: noop,
      }),
    ),
  );
  return [...container.querySelectorAll('[data-testid="claim-sum"]')].map((each) => ({
    line: each.textContent,
    gap: each.classList.contains("claim-card-says"),
  }));
}

describe.each(CASES)("a checked total's card ($language)", (example) => {
  const GAP: CheckedSum = { column: "Q1", says: "400", adds: "410", differs: true };
  const FITS: CheckedSum = { column: "Q2", says: "400", adds: "400" };

  // protects=the card of a total that doesn't add up gives both figures, on a Supported sentence too (#2994); fails_when=the line is missing or doesn't stand out
  test("says what the rows add to and what the total says", async () => {
    expect(await card(example.language, example.sentence, [GAP])).toEqual([
      { line: example.differs, gap: true },
    ]);
  });

  // protects=a total the rows agree with is said quietly, and a row of totals names only the columns that don't add up (#2994); fails_when=an agreeing column is listed beside a wrong one
  test("names the column that doesn't add up, and an agreeing total quietly", async () => {
    expect(await card(example.language, example.sentence, [GAP, FITS])).toEqual(
      example.inColumns.map((line) => ({ line, gap: true })),
    );
    expect(await card(example.language, example.sentence, [FITS])).toEqual([
      { line: example.agrees, gap: false },
    ]);
  });

  // protects=nothing is said about a sum that wasn't read, or that was read before the rows changed (#2994); fails_when=an old or absent sum shows a line
  test("says nothing without a sum, or once the check is out of date", async () => {
    expect(await card(example.language, example.sentence, undefined)).toEqual([]);
    expect(await card(example.language, example.sentence, [GAP], "needs-recheck")).toEqual([]);
  });
});
