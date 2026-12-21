/**
 * Pins two CitationView wiring contracts (#4292):
 * 1. `CitationView` passes `cardShown` to `useQuoteLook` so mounting a Note with stale Citations
 *    runs zero `lookElsewhere: true` IPC calls until the User opens a card.
 * 2. When a Citation's words changed, `CitationView` hides Update the sentence on a truly
 *    textless Block, saying why in one line beside Keep citing the old version (#4637), and offers
 *    it on a Citation alone on a hard-break line below a sentence.
 */
import { getSchema } from "@tiptap/core";
import { act, type ComponentType, createElement, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { CITATION_NODE } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { mountViewerDom } from "../helpers/viewerDom";

vi.mock("../../src/renderer/src/editor/Popover", () => ({
  Popover: ({ children }: { children: ReactNode }) => children,
  registerNativePopover: () => undefined,
  unregisterNativePopover: () => undefined,
}));

const schema = getSchema(noteExtensions());
const calls: Record<string, unknown>[] = [];
let recheckHandler: (input: Record<string, unknown>) => Promise<unknown> = async () => null;
let mounted: ReturnType<typeof mountViewerDom> | null = null;

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  calls.length = 0;
  vi.unstubAllGlobals();
});

async function mountCitation(params: {
  docId: string;
  version: string;
  content: object[];
  attrs: Record<string, unknown>;
}) {
  mounted = mountViewerDom(() => ({ status: 200, bytes: new Uint8Array() }), {
    listConversations: () => Promise.resolve([]),
    recheckCitation: async (input: Record<string, unknown>) => {
      calls.push(input);
      return recheckHandler(input);
    },
  });
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({
    status: { kind: "ready" },
    documents: [{ id: params.docId, name: "Terms.md", contentHash: params.version }],
    library: null,
    minds: [],
    keptCitationTexts: [],
  } as never);
  const { MindIdContext } = await import("../../src/renderer/src/editor/mindContext");
  const viewPath = "../../src/renderer/src/editor/CitationView";
  const { CitationView }: { CitationView: ComponentType<Record<string, unknown>> } = await import(
    viewPath
  );
  const pmDoc = schema.nodeFromJSON({ type: "doc", content: params.content });
  let citePos = 0;
  pmDoc.descendants((node, pos) => {
    if (node.type.name === CITATION_NODE) {
      citePos = pos;
      return false;
    }
    return true;
  });
  const view = mounted;
  await act(() =>
    view.root.render(
      createElement(
        MindIdContext.Provider,
        { value: "mind-1" },
        createElement(CitationView, {
          node: { attrs: params.attrs },
          editor: { isEditable: true, state: { doc: pmDoc } },
          getPos: () => citePos,
          deleteNode: () => undefined,
          updateAttributes: () => undefined,
          decorations: [],
        } as never),
      ),
    ),
  );
  return view;
}

test("CitationView keeps whole-version lookElsewhere lazy until cardShown becomes true (#4292)", async () => {
  const notAtPlace = {
    check: "not-found",
    checkReason: "quote-not-on-pages",
    contentHash: "version-2-lazy",
    pageFrom: 1,
    pageTo: 1,
    location: null,
    passageId: null,
    changed: null,
  };
  recheckHandler = async (input) =>
    input.lookElsewhere
      ? { ...notAtPlace, elsewhere: { location: { kind: "page", from: 2, to: 2 } } }
      : notAtPlace;

  const attrs = {
    id: "c-lazy",
    passageId: null,
    documentId: "doc-lazy",
    documentName: "Terms.md",
    contentHash: "version-1-lazy",
    pageFrom: 1,
    pageTo: 1,
    location: { kind: "page", from: 1, to: 1 },
    quote: "The term is 60 days from the start.",
    check: "found",
    checkReason: null,
  };
  const view = await mountCitation({
    docId: "doc-lazy",
    version: "version-2-lazy",
    attrs,
    content: [
      {
        type: "paragraph",
        attrs: { id: "p-lazy" },
        content: [
          { type: "text", text: "The term is 60 days." },
          { type: CITATION_NODE, attrs },
        ],
      },
    ],
  });

  await vi.waitFor(() => expect(calls).toHaveLength(1));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(calls.filter((each) => each.lookElsewhere === true)).toHaveLength(0);

  const chip = view.container.querySelector('[data-testid="citation-chip"]');
  expect(chip).not.toBeNull();
  await act(async () => {
    chip?.dispatchEvent(new Event("click", { bubbles: true }));
  });
  await vi.waitFor(() =>
    expect(calls.filter((each) => each.lookElsewhere === true)).toHaveLength(1),
  );
});

test("CitationView omits Update the sentence on a textless Block, says why, and shows it for a hard-break line Citation (#4292 B2, #4637)", async () => {
  const changedRecheck = (contentHash: string) => ({
    check: "not-found",
    checkReason: "quote-not-on-pages",
    contentHash,
    pageFrom: 1,
    pageTo: 1,
    location: null,
    passageId: null,
    changed: {
      parts: [{ kind: "same", text: "The fee is " }],
      now: {
        check: "found",
        checkReason: null,
        passageId: "p2",
        contentHash,
        pageFrom: 1,
        pageTo: 1,
        location: { kind: "page", from: 1, to: 1 },
        quote: "The fee is 7 per cent.",
      },
    },
  });

  const openAndCheckUpdateButton = async (
    docId: string,
    content: object[],
    attrs: Record<string, unknown>,
  ) => {
    const version = `v2-${docId}`;
    recheckHandler = async () => changedRecheck(version);
    const view = await mountCitation({ docId, version, content, attrs });
    await vi.waitFor(() => expect(calls.some((each) => each.documentId === docId)).toBe(true));
    const chip = view.container.querySelector('[data-testid="citation-chip"]');
    expect(chip).not.toBeNull();
    await act(async () => {
      chip?.dispatchEvent(new Event("click", { bubbles: true }));
    });
    const docBody = view.container.ownerDocument.body;
    await vi.waitFor(() =>
      expect(docBody.querySelector('[data-testid="citation-badge"]')).not.toBeNull(),
    );
    const shown = {
      update: docBody.querySelector('[data-testid="citation-update"]') !== null,
      keep: docBody.querySelector('[data-testid="citation-keep-old"]') !== null,
      why: docBody.querySelector('[data-testid="citation-stands-alone"]')?.textContent ?? null,
    };
    await mounted?.unmount();
    mounted = null;
    return shown;
  };

  const textlessAttrs = {
    id: "c-b2-textless",
    passageId: null,
    documentId: "doc-b2-textless",
    documentName: "Terms.md",
    contentHash: "v1-doc-b2-textless",
    pageFrom: 1,
    pageTo: 1,
    location: { kind: "page", from: 1, to: 1 },
    quote: "The fee is 5 per cent.",
    check: "found",
    checkReason: null,
  };
  expect(
    await openAndCheckUpdateButton(
      "doc-b2-textless",
      [
        {
          type: "paragraph",
          attrs: { id: "p-textless" },
          content: [{ type: CITATION_NODE, attrs: textlessAttrs }],
        },
      ],
      textlessAttrs,
    ),
  ).toEqual({
    update: false,
    keep: true,
    why: "This Citation stands alone, so there’s no sentence to update.",
  });

  const hbAttrs = {
    ...textlessAttrs,
    id: "c-b2-hb",
    documentId: "doc-b2-hb",
    contentHash: "v1-doc-b2-hb",
  };
  expect(
    await openAndCheckUpdateButton(
      "doc-b2-hb",
      [
        {
          type: "paragraph",
          attrs: { id: "p-hb" },
          content: [
            { type: "text", text: "The fee is 5 per cent." },
            { type: "hardBreak" },
            { type: CITATION_NODE, attrs: hbAttrs },
          ],
        },
      ],
      hbAttrs,
    ),
  ).toEqual({ update: true, keep: true, why: null });
});
