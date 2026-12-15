/**
 * Accepting an Update rewrite in an open Note shrinks the paragraph while creating the new
 * Citation's ReactNodeView. Inside ProseMirror's `updateChildren`, Tiptap's `flushSync` can
 * re-render the doomed old `CitationView` (for example after `finishCitationUpdate`) before
 * `destroyRest()` detaches its `CustomNodeViewDesc`, so `getPos()` sums the expanded new text
 * plus the old children and returns a position past `editor.state.doc.content.size` (#1741).
 *
 * Neither `citationSentence` helpers nor render-time NodeView lookups may throw `RangeError`
 * and crash the Note panel when `getPos()` is out of range for `editor.state.doc`.
 */
import { Editor, getSchema } from "@tiptap/core";
import { EditorContent, ReactNodeViewRenderer } from "@tiptap/react";
import {
  act,
  Component,
  type ComponentType,
  createElement,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  CITATION_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import {
  citationSentenceSpan,
  sentenceAround,
  sentenceForUpdate,
} from "../../src/renderer/src/editor/citationSentence";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { mountViewerDom } from "../helpers/viewerDom";

vi.mock("../../src/renderer/src/editor/Popover", () => ({
  Popover: ({ children }: { children: ReactNode }) => children,
  registerNativePopover: () => undefined,
  unregisterNativePopover: () => undefined,
}));

const OLD = "For the Supplier, the notice period is sixty (60) days.";
const NEW = "For the Supplier, the notice period is forty-five (45) days.";

class TestBoundary extends Component<
  { onError: (error: Error) => void; children?: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(error: Error, _info: ErrorInfo) {
    this.props.onError(error);
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

let mounted: ReturnType<typeof mountViewerDom> | null = null;
let liveEditor: Editor | null = null;

afterEach(async () => {
  if (liveEditor && !liveEditor.isDestroyed) liveEditor.destroy();
  liveEditor = null;
  await mounted?.unmount();
  mounted = null;
  vi.unstubAllGlobals();
});

describe("CitationView and citationSentence with transient out-of-range getPos (#1741)", () => {
  // protects=sentenceAround, sentenceForUpdate, and citationSentenceSpan return null instead of throwing RangeError when given a position outside doc.content.size (#1741); fails_when=doc.resolve(pos) throws RangeError on a stale or negative position
  test("citationSentence helpers return null for out-of-range positions instead of throwing", () => {
    const schema = getSchema(noteExtensions());
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: `He wrote [\u2060sic] | and so on. ${NEW}` },
            {
              type: CITATION_NODE,
              attrs: {
                id: "cite-new",
                documentId: "doc-1",
                documentName: "Amendment.md",
                contentHash: "hash-new",
                quote: NEW,
                check: "found",
              },
            },
            { type: "text", text: " Either party may end it in writing." },
          ],
        },
      ],
    });
    expect(doc.content.size).toBeLessThan(169);
    expect(sentenceForUpdate(doc, 169)).toBeNull();
    expect(sentenceAround(doc, 169)).toBeNull();
    expect(citationSentenceSpan(doc, 169)).toBeNull();
    expect(sentenceForUpdate(doc, doc.content.size)).toBeNull();
    expect(sentenceForUpdate(doc, -1)).toBeNull();
  });

  // protects=accepting a citation-update proposal while finishCitationUpdate re-renders the outgoing CitationView never throws RangeError from ProseMirror updateChildren flushSync and leaves the new Citation chip rendered (#1741); fails_when=the outgoing CitationView calls doc.resolve with a transient pos > doc.content.size and crashes the panel boundary
  test("real EditorContent + CitationView survives Update proposal accept during finishCitationUpdate without crashing", async () => {
    mounted = mountViewerDom(() => ({ status: 200, bytes: new Uint8Array() }), {
      listConversations: () => Promise.resolve([]),
      recheckCitation: async () => ({
        check: "not-found",
        checkReason: "quote-not-on-pages",
        contentHash: "hash-new",
        pageFrom: 1,
        pageTo: 1,
        location: null,
        passageId: "p-new",
        changed: {
          now: {
            quote: NEW,
            passageId: "p-new",
            contentHash: "hash-new",
            pageFrom: 1,
            pageTo: 1,
            location: { kind: "page", from: 1, to: 1 },
          },
          parts: [
            { text: "For the Supplier, the notice period is ", kind: "same" },
            { text: "sixty (60)", kind: "removed" },
            { text: "forty-five (45)", kind: "added" },
            { text: " days.", kind: "same" },
          ],
        },
      }),
    });
    vi.stubGlobal("navigator", {
      userAgent: "node",
      platform: "Linux",
      languages: ["en"],
      maxTouchPoints: 0,
    });
    vi.stubGlobal("getComputedStyle", () => ({
      fontStyle: "",
      fontWeight: "",
      fontSize: "",
      fontFamily: "",
    }));
    vi.stubGlobal("requestAnimationFrame", () => 0);
    vi.stubGlobal("MutationObserver", undefined);
    vi.stubGlobal(
      "window",
      new Proxy(window, {
        get: (target, prop, receiver) =>
          prop === "MutationObserver" ? undefined : Reflect.get(target, prop, receiver),
      }),
    );
    const { useAppStore } = await import("../../src/renderer/src/store");
    useAppStore.setState({
      status: { kind: "ready" },
      documents: [{ id: "doc-1", name: "Amendment.md", contentHash: "hash-new" }],
      library: null,
      minds: [],
      keptCitationTexts: [],
    } as never);
    const { MindIdContext } = await import("../../src/renderer/src/editor/mindContext");
    const { CitationView } = await import("../../src/renderer/src/editor/CitationView");
    const { citationUpdateKey, finishCitationUpdate, startCitationUpdate } = await import(
      "../../src/renderer/src/citationUpdateState"
    );

    const oldAttrs = {
      id: "cite-old",
      passageId: "p-old",
      documentId: "doc-1",
      documentName: "Amendment.md",
      contentHash: "hash-old",
      pageFrom: 1,
      pageTo: 1,
      location: { kind: "page", from: 1, to: 1 },
      quote: OLD,
      check: "found",
      checkReason: null,
      [PROPOSAL_ATTRIBUTE]: { id: "prop-1", kind: "delete" },
    };
    const newAttrs = {
      id: "cite-new",
      passageId: "p-new",
      documentId: "doc-1",
      documentName: "Amendment.md",
      contentHash: "hash-new",
      pageFrom: 1,
      pageTo: 1,
      location: { kind: "page", from: 1, to: 1 },
      quote: NEW,
      check: "found",
      checkReason: null,
    };
    const removeMark = { type: PROPOSAL_DELETE_MARK, attrs: { id: "prop-1" } };
    const insertMark = { type: PROPOSAL_INSERT_MARK, attrs: { id: "prop-1" } };

    const editor = new Editor({
      extensions: noteExtensions({
        citationView: ReactNodeViewRenderer(CitationView),
      }),
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: { id: "block-1" },
            content: [
              { type: "text", text: "He wrote [" },
              { type: "text", text: "\u2060", marks: [insertMark] },
              { type: "text", text: "sic] | and so on. For the Supplier, the notice period is " },
              { type: "text", text: "sixty", marks: [removeMark] },
              { type: "text", text: "forty-five", marks: [insertMark] },
              { type: "text", text: " (" },
              { type: "text", text: "60", marks: [removeMark] },
              { type: "text", text: "45", marks: [insertMark] },
              { type: "text", text: ") days" },
              { type: CITATION_NODE, attrs: oldAttrs },
              {
                type: CITATION_NODE,
                attrs: { ...newAttrs, [PROPOSAL_ATTRIBUTE]: { id: "prop-1", kind: "insert" } },
              },
              { type: "text", text: ". Either party may end it in writing." },
            ],
          },
        ],
      },
    });
    liveEditor = editor;

    const key = citationUpdateKey("mind-1", oldAttrs);
    startCitationUpdate(key);

    const caught: Error[] = [];
    const view = mounted;
    await act(async () => {
      view.root.render(
        createElement(
          TestBoundary,
          { onError: (error) => caught.push(error) },
          createElement(
            MindIdContext.Provider,
            { value: "mind-1" },
            createElement(EditorContent, { editor }),
          ),
        ),
      );
      await Promise.resolve();
    });
    // Wait for useCitationRecheck to resolve so recheckAsked && newVersion && wordsChanged are true.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // Simulate finishCitationUpdate queueing a re-render on the outgoing CitationView right before
    // ProseMirror dispatches the accept transaction that replaces the proposal and instantiates
    // the accepted CitationView (whose ReactRenderer calls flushSync inside updateChildren).
    const acceptedDoc = editor.schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "block-1" },
          content: [
            {
              type: "text",
              text: "He wrote [\u2060sic] | and so on. For the Supplier, the notice period is forty-five (45) days",
            },
            { type: CITATION_NODE, attrs: newAttrs },
            { type: "text", text: ". Either party may end it in writing." },
          ],
        },
      ],
    });
    const acceptedParagraph = acceptedDoc.firstChild;
    expect(acceptedParagraph).not.toBeNull();
    await act(async () => {
      finishCitationUpdate(key);
      if (acceptedParagraph) {
        editor.view.dispatch(
          editor.state.tr.replaceWith(
            1,
            editor.state.doc.content.size - 1,
            acceptedParagraph.content,
          ),
        );
      }
      await Promise.resolve();
    });

    expect(caught).toEqual([]);
    const chips = view.container.querySelectorAll('[data-testid="citation-chip"]');
    expect(chips.length).toBe(1);
    expect(chips[0]?.getAttribute("data-recheck")).not.toBe("true");
  });

  // protects=CitationView with a stale out-of-range getPos never throws in citationSignOff (sentenceAround) (#1741); fails_when=sentenceAround calls doc.resolve(pos) unchecked
  test("CitationView handles stale getPos past doc.content.size without throwing in signOff", async () => {
    mounted = mountViewerDom(() => ({ status: 200, bytes: new Uint8Array() }), {
      listConversations: () => Promise.resolve([]),
      recheckCitation: async () => null,
    });
    vi.stubGlobal("navigator", {
      userAgent: "node",
      platform: "Linux",
      languages: ["en"],
      maxTouchPoints: 0,
    });
    vi.stubGlobal("getComputedStyle", () => ({
      fontStyle: "",
      fontWeight: "",
      fontSize: "",
      fontFamily: "",
    }));
    vi.stubGlobal("requestAnimationFrame", () => 0);
    const { useAppStore } = await import("../../src/renderer/src/store");
    useAppStore.setState({
      status: { kind: "ready" },
      documents: [{ id: "doc-1", name: "Amendment.md", contentHash: "hash-new" }],
      library: null,
      minds: [],
      keptCitationTexts: [],
    } as never);
    const { MindIdContext, SignOffsContext } = await import(
      "../../src/renderer/src/editor/mindContext"
    );
    const viewPath = "../../src/renderer/src/editor/CitationView";
    const { CitationView }: { CitationView: ComponentType<Record<string, unknown>> } = await import(
      viewPath
    );
    const schema = getSchema(noteExtensions());
    const pmDoc = schema.nodeFromJSON({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Short." }] }],
    });
    const caught: Error[] = [];
    const view = mounted;
    await act(() =>
      view.root.render(
        createElement(
          TestBoundary,
          { onError: (error) => caught.push(error) },
          createElement(
            MindIdContext.Provider,
            { value: "mind-1" },
            createElement(
              SignOffsContext.Provider,
              {
                value: [
                  {
                    id: "so-1",
                    target: { kind: "citation", id: "cite-stale" },
                    personId: "p-1",
                    name: "Tester",
                    at: "2026-12-15T00:00:00.000Z",
                    contentHash: "old-basis",
                    deletedAt: null,
                    versions: {},
                  },
                ],
              },
              createElement(CitationView, {
                node: {
                  attrs: {
                    id: "cite-stale",
                    documentId: "doc-1",
                    documentName: "Amendment.md",
                    contentHash: "hash-old",
                    quote: OLD,
                    check: "found",
                    checkReason: null,
                  },
                },
                editor: { isEditable: true, state: { doc: pmDoc } },
                getPos: () => 169,
                deleteNode: () => undefined,
                updateAttributes: () => undefined,
                decorations: [],
              } as never),
            ),
          ),
        ),
      ),
    );
    expect(caught).toEqual([]);
  });

  // protects=CitationView with an open card and a stale out-of-range getPos never throws in answerAround (#1741); fails_when=answerAround calls editor.state.doc.resolve(pos) unchecked
  test("CitationView handles stale getPos past doc.content.size when its card is open (answerAround)", async () => {
    mounted = mountViewerDom(() => ({ status: 200, bytes: new Uint8Array() }), {
      listConversations: () => Promise.resolve([]),
      recheckCitation: async () => null,
    });
    vi.stubGlobal("navigator", {
      userAgent: "node",
      platform: "Linux",
      languages: ["en"],
      maxTouchPoints: 0,
    });
    vi.stubGlobal("getComputedStyle", () => ({
      fontStyle: "",
      fontWeight: "",
      fontSize: "",
      fontFamily: "",
    }));
    vi.stubGlobal("requestAnimationFrame", () => 0);
    const { useAppStore } = await import("../../src/renderer/src/store");
    useAppStore.setState({
      status: { kind: "ready" },
      documents: [{ id: "doc-1", name: "Amendment.md", contentHash: "hash-old" }],
      library: null,
      minds: [],
      keptCitationTexts: [],
    } as never);
    const { MindIdContext } = await import("../../src/renderer/src/editor/mindContext");
    const viewPath = "../../src/renderer/src/editor/CitationView";
    const { CitationView }: { CitationView: ComponentType<Record<string, unknown>> } = await import(
      viewPath
    );
    const schema = getSchema(noteExtensions());
    const pmDoc = schema.nodeFromJSON({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Short." }] }],
    });
    const caught: Error[] = [];
    const view = mounted;
    await act(() =>
      view.root.render(
        createElement(
          TestBoundary,
          { onError: (error) => caught.push(error) },
          createElement(
            MindIdContext.Provider,
            { value: "mind-1" },
            createElement(CitationView, {
              node: {
                attrs: {
                  id: "cite-open",
                  documentId: "doc-1",
                  documentName: "Amendment.md",
                  contentHash: "hash-old",
                  quote: OLD,
                  check: "not-found",
                  checkReason: "quote-not-on-pages",
                },
              },
              editor: { isEditable: true, state: { doc: pmDoc } },
              getPos: () => 169,
              deleteNode: () => undefined,
              updateAttributes: () => undefined,
              decorations: [],
            } as never),
          ),
        ),
      ),
    );
    const chip = view.container.querySelector('[data-testid="citation-chip"]');
    expect(chip).not.toBeNull();
    await act(async () => {
      chip?.dispatchEvent(new Event("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(caught).toEqual([]);
  });
});
