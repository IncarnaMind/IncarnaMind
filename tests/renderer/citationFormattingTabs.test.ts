import { Editor } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CitationFormatRequest } from "../../src/core/api";
import { CALCULATED_FIGURE_NODE, CITATION_NODE, FOOTNOTE_NODE } from "../../src/core/api";
import type { CitationStyleId } from "../../src/shared/citationStyles";
import { FORMULA_VERSION } from "../../src/shared/formula";

/*
 * One Note open in two tabs: each tab's editor keeps the Note's formatting in step, and closing one
 * leaves the other's, so its Export menu still names the style and its Try again still asks.
 */

const formatCitations = vi.fn((_request: CitationFormatRequest) =>
  Promise.resolve({
    form: "in-text" as "in-text" | "note",
    clusters: [] as { runs: { text: string }[] }[],
    bibliography: [],
  }),
);
vi.mock("../../src/renderer/src/core", () => ({ core: { formatCitations } }));
vi.mock("../../src/renderer/src/store", () => {
  const store = { documents: [] };
  return {
    useAppStore: Object.assign((select: (value: typeof store) => unknown) => select(store), {
      getState: () => store,
    }),
  };
});

const { CitationClusters } = await import("../../src/renderer/src/editor/citationClusters");
const { noteExtensions } = await import("../../src/renderer/src/editor/noteSchema");
const { retryFormatting, useCitationFormatting, useCitationFormattingFor } = await import(
  "../../src/renderer/src/citationFormatting"
);

const MIND = "mind-1";

let root: Root | null = null;
const editors: Editor[] = [];
beforeEach(() => {
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  const window = document.defaultView;
  const globals: Record<string, unknown> = {
    document,
    window,
    Element: window.Element,
    HTMLElement: window.HTMLElement,
    Node: window.Node,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
  root = createRoot(document.createElement("div", {}));
  formatCitations.mockClear();
  useCitationFormatting.setState({ minds: {} });
});
afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  for (const editor of editors.splice(0)) editor.destroy();
  vi.unstubAllGlobals();
});

const anEditor = () => {
  const editor = new Editor({
    element: globalThis.document.createElement("div"),
    extensions: noteExtensions(),
    content: { type: "doc", content: [{ type: "paragraph" }] },
  });
  editors.push(editor);
  return editor;
};

function Tab({ editor, style }: { editor: Editor; style: CitationStyleId }) {
  useCitationFormattingFor(editor, style, MIND, "en");
  return null;
}

/** The Note's tabs, each its own editor, as the given ones are open. */
const show = (tabs: readonly { editor: Editor; style: CitationStyleId }[]) =>
  act(() =>
    root?.render(
      createElement(
        Fragment,
        null,
        tabs.map((tab, index) => createElement(Tab, { key: String(index), ...tab })),
      ),
    ),
  );

const formattingNow = () => useCitationFormatting.getState().minds[MIND];

describe("one Note in two tabs (#3943)", () => {
  // protects=closing one of a Numbered Note's two tabs leaves the formatting the other keeps, so its Export menu still names the style, and it goes once the last tab closes; fails_when=the closed tab's editor forgets the Mind's formatting while another tab shows it; no_claim=how Numbered markers are drawn.
  test("closing one tab of a Numbered Note keeps its style for the other, until the last closes", async () => {
    const first = { editor: anEditor(), style: "numbered" as const };
    const second = { editor: anEditor(), style: "numbered" as const };
    await show([first, second]);
    expect(formattingNow()?.style).toBe("numbered");

    await show([second]);
    expect(formattingNow()?.style).toBe("numbered");
    await act(() => {
      second.editor.commands.insertContent("Tides turn twice a day.");
    });
    expect(formattingNow()?.style).toBe("numbered");

    await show([]);
    expect(formattingNow()).toBeUndefined();
  });

  // protects=Try again on a Note open in two tabs asks again after the tab that opened last closes; fails_when=the closed tab takes the Note's Try again with it; no_claim=what a formatting problem says.
  test("Try again asks once, from whichever tab is still open", async () => {
    const first = { editor: anEditor(), style: "apa" as CitationStyleId };
    const second = { editor: anEditor(), style: "apa" as CitationStyleId };
    await show([first, second]);
    await act(async () => {
      await Promise.resolve();
    });
    const asked = formatCitations.mock.calls.length;
    expect(asked).toBeGreaterThan(0);

    await show([first]);
    await act(async () => {
      retryFormatting(MIND);
      await Promise.resolve();
    });
    expect(formatCitations).toHaveBeenCalledTimes(asked + 1);
    expect(formattingNow()?.style).toBe("apa");
  });

  test("in a note style with a User footnote, the editor formats each Citation cluster apart like exports", async () => {
    formatCitations.mockImplementation((request: CitationFormatRequest) =>
      Promise.resolve({
        form: "note",
        clusters: request.clusters.map((_, index) => ({
          runs: [{ text: index === 0 ? "Kahneman 1979." : "ibid." }],
        })),
        bibliography: [],
      }),
    );
    const citeAttrs = (page: number) => ({
      documentId: "doc-1",
      documentName: "Paper",
      contentHash: "h1",
      quote: "Loss aversion.",
      pageFrom: page,
      pageTo: page,
    });
    const editor = new Editor({
      element: globalThis.document.createElement("div"),
      extensions: [...noteExtensions(), CitationClusters],
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "First." },
              { type: CITATION_NODE, attrs: citeAttrs(1) },
            ],
          },
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Aside." },
              { type: FOOTNOTE_NODE, content: [{ type: "text", text: "User note." }] },
            ],
          },
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Second." },
              { type: CITATION_NODE, attrs: citeAttrs(2) },
            ],
          },
        ],
      },
    });
    editors.push(editor);

    await show([{ editor, style: "oscola" }]);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const formatted = formattingNow()?.formatted;
    expect(formatted?.clusters).toHaveLength(2);
    expect(formatted?.clusters[0]?.runs.map((r) => r.text).join("")).toBe("Kahneman 1979.");
    expect(formatted?.clusters[1]?.runs.map((r) => r.text).join("")).toBe("Kahneman 1979.");
  });

  test("in a note style, an ordinary calculated figure keeps short forms while a lost-Analysis figure formats Citations in full", async () => {
    formatCitations.mockImplementation((request: CitationFormatRequest) =>
      Promise.resolve({
        form: "note",
        clusters: request.clusters.map((_, index) => ({
          runs: [{ text: index === 0 ? "Kahneman 1979." : "ibid." }],
        })),
        bibliography: [],
      }),
    );
    const citeAttrs = (page: number) => ({
      documentId: "doc-1",
      documentName: "Paper",
      contentHash: "h1",
      quote: "Loss aversion.",
      pageFrom: page,
      pageTo: page,
    });
    const ordinaryFigure = {
      type: CALCULATED_FIGURE_NODE,
      attrs: {
        id: "fig-ordinary",
        analysisId: null,
        figure: {
          label: "Total",
          formula: "a",
          inputs: [
            {
              name: "a",
              label: "A",
              cell: null,
              unitStatement: null,
              number: {
                chars: "42",
                at: 0,
                value: 42,
                scale: 1,
                scaleWord: null,
                unit: { kind: "plain" },
                decimals: 0,
                approximate: false,
                reading: null,
              },
              citation: {
                passageId: "p-1",
                documentId: "doc-1",
                documentName: "Paper",
                contentHash: "h1",
                quote: "42",
                check: "found",
                checkReason: null,
                pageFrom: 1,
                pageTo: 1,
                location: { kind: "page", from: 1, to: 1 },
              },
            },
          ],
          value: 42,
          unit: { kind: "plain" },
          approximate: false,
          shown: "42",
          show: { language: "en", as: null, decimals: null, scale: null },
          literals: [],
          engine: FORMULA_VERSION,
          written: null,
        },
      },
    };
    const lostFigure = {
      type: CALCULATED_FIGURE_NODE,
      attrs: {
        id: "fig-lost",
        analysisId: "missing-analysis",
        figure: {
          label: "Total",
          formula: "",
          inputs: [],
          value: 42,
          unit: { kind: "plain" },
          approximate: false,
          shown: "42",
          show: { language: "en", as: null, decimals: null, scale: null },
          literals: [],
          engine: FORMULA_VERSION,
          written: null,
          analysis: { analysis: 1, result: "total" },
        },
      },
    };
    const makeEditor = (figure: object) => {
      const ed = new Editor({
        element: globalThis.document.createElement("div"),
        extensions: [...noteExtensions(), CitationClusters],
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "First." },
                { type: CITATION_NODE, attrs: citeAttrs(1) },
              ],
            },
            {
              type: "paragraph",
              content: [{ type: "text", text: "Total " }, figure],
            },
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Second." },
                { type: CITATION_NODE, attrs: citeAttrs(2) },
              ],
            },
          ],
        },
      });
      editors.push(ed);
      return ed;
    };

    await show([{ editor: makeEditor(ordinaryFigure), style: "oscola" }]);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(
      formattingNow()
        ?.formatted?.clusters[1]?.runs.map((r) => r.text)
        .join(""),
    ).toBe("ibid.");

    await show([{ editor: makeEditor(lostFigure), style: "oscola" }]);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(
      formattingNow()
        ?.formatted?.clusters[1]?.runs.map((r) => r.text)
        .join(""),
    ).toBe("Kahneman 1979.");
  });
});
