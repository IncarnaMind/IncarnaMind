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
import Collaboration from "@tiptap/extension-collaboration";
import { EditorContent, ReactNodeViewRenderer } from "@tiptap/react";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import {
  act,
  Component,
  type ComponentType,
  createElement,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  CITATION_NODE,
  type CitationAttributes,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import {
  citationSentenceSpan,
  sentenceAround,
  sentenceForUpdate,
} from "../../src/renderer/src/editor/citationSentence";
import { resolveDocPos } from "../../src/renderer/src/editor/docPos";
import { marginTargetAt } from "../../src/renderer/src/editor/marginMarks";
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

  // protects=resolveDocPos enforces one [0, doc.content.size) rule shared by resolveTextblockPos and NodeView guards, rejecting pos === doc.content.size so AnalysisTableView does not resolve the whole doc (#1741); fails_when=pos === doc.content.size is accepted by NodeView guards or throws
  test("resolveDocPos and AnalysisTableView agree with resolveTextblockPos at pos === doc.content.size (#1741)", async () => {
    mounted = mountViewerDom(() => ({ status: 200, bytes: new Uint8Array() }), {
      listConversations: () => Promise.resolve([]),
      listAgentRequests: () => Promise.resolve([]),
      listRunningChecks: () => Promise.resolve([]),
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
      documents: [],
      library: null,
      minds: [],
      keptCitationTexts: [],
    } as never);
    const analysisViewPath = "../../src/renderer/src/editor/AnalysisTableView";
    const { AnalysisTableView }: { AnalysisTableView: ComponentType<Record<string, unknown>> } =
      await import(analysisViewPath);

    const editor = new Editor({
      extensions: noteExtensions(),
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Whole Note body." }] }],
      },
    });
    liveEditor = editor;
    const end = editor.state.doc.content.size;

    expect(resolveDocPos(editor.state.doc, 0)).not.toBeNull();
    expect(resolveDocPos(editor.state.doc, 1)).not.toBeNull();
    expect(resolveDocPos(editor.state.doc, end)).toBeNull();
    expect(resolveDocPos(editor.state.doc, end + 10)).toBeNull();
    expect(resolveDocPos(editor.state.doc, -1)).toBeNull();
    expect(resolveDocPos(editor.state.doc, undefined)).toBeNull();
    expect(resolveDocPos(editor.state.doc, Number.NaN)).toBeNull();
    expect(sentenceForUpdate(editor.state.doc, end)).toBeNull();
    expect(sentenceAround(editor.state.doc, end)).toBeNull();
    expect(citationSentenceSpan(editor.state.doc, end)).toBeNull();

    const caught: Error[] = [];
    const view = mounted;
    await act(() =>
      view.root.render(
        createElement(
          TestBoundary,
          { onError: (error) => caught.push(error) },
          createElement(AnalysisTableView, {
            node: { attrs: { binding: null, number: 1 } },
            editor,
            doc: null,
            getPos: () => end,
            deleteNode: () => undefined,
            updateAttributes: () => undefined,
            decorations: [],
          } as never),
        ),
      ),
    );
    expect(caught).toEqual([]);
    const button = view.container.querySelector('[data-testid="analysis-table-marker-open"]');
    expect(button).not.toBeNull();
    expect(button?.getAttribute("aria-label") ?? "").not.toContain("Whole Note body.");
  });

  // protects=CitationView "Use the Document's wording" reads getPos() at press time rather than render-time wordingFix.citation (#1741); fails_when=shifting the Citation before pressing the button applies against the stale position and fails to replace the wording
  test("CitationView Use the Document's wording reads live getPos() when pressed (#1741)", async () => {
    mounted = mountViewerDom(() => ({ status: 200, bytes: new Uint8Array() }), {
      listConversations: () => Promise.resolve([]),
      recheckCitation: async () => null,
      checkSentences: async () => ({
        kind: "checked",
        sentences: 1,
        checked: 1,
        smallModel: false,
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

    const { useAppStore } = await import("../../src/renderer/src/store");
    useAppStore.setState({
      status: { kind: "ready" },
      documents: [{ id: "policy", name: "Policy", contentHash: "v1" }],
      library: null,
      minds: [],
      keptCitationTexts: [],
    } as never);
    const { MindIdContext } = await import("../../src/renderer/src/editor/mindContext");
    const { ClaimChecks } = await import("../../src/renderer/src/editor/claimChecks");
    const { CitationNumbers } = await import("../../src/renderer/src/editor/citationNumbers");
    const viewPath = "../../src/renderer/src/editor/CitationView";
    const { CitationView }: { CitationView: ComponentType<Record<string, unknown>> } = await import(
      viewPath
    );

    const sentence = "The policy says “the vendor’s ‘soft weight’ rule applies to 4 orders”";
    const answerWords = "the vendor’s ‘soft weight’ rule applies to 4 orders";
    const docWording = "the vendor’s “soft weight” rule applies to 4 orders";
    const checkAttrs: ClaimCheckAttributes = {
      id: "check-wording",
      request: "req-wording",
      action: "check-against-documents",
      state: "unsupported",
      reason: null,
      detail: null,
      providerId: "anthropic",
      modelId: "claude-haiku-5-5",
      text: sentence,
      evidence: null,
      says: null,
      unsupported: null,
      calculation: null,
      citedCaseUnchecked: false,
      citedCaseFound: false,
      scope: { folderId: null, widened: false },
      versions: [],
      excluded: [],
      checkedAt: "2026-01-01T00:00:00.000Z",
    };
    const citeAttrs: CitationAttributes = {
      passageId: "passage-1",
      documentId: "policy",
      documentName: "Policy",
      contentHash: "v1",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: docWording,
      check: "not-found",
      checkReason: "quoted-words-not-on-pages",
      quotedWords: {
        answer: [{ text: answerWords, found: false }],
        closest: [
          { text: "Section 4: ", found: false },
          { text: docWording, found: true },
          { text: ".", found: false },
        ],
        documentWording: docWording,
      },
    };
    const blocks = [
      {
        type: "paragraph",
        attrs: { id: "block-wording" },
        content: [
          {
            type: "text",
            text: sentence,
            marks: [{ type: CLAIM_CHECK_MARK, attrs: checkAttrs }],
          },
          { type: CITATION_NODE, attrs: citeAttrs },
        ],
      },
    ];
    const seed = new Editor({
      element: null,
      extensions: noteExtensions(),
      content: { type: "doc", content: blocks },
    });
    const ydoc = new Y.Doc();
    prosemirrorToYXmlFragment(seed.state.doc, ydoc.getXmlFragment(MIND_CONTENT_FIELD));
    seed.destroy();

    const editor = new Editor({
      element: document.createElement("div"),
      content: { type: "doc", content: blocks },
      extensions: [
        ...noteExtensions(),
        ClaimChecks,
        CitationNumbers,
        Collaboration.configure({ document: ydoc, field: MIND_CONTENT_FIELD }),
      ],
    });
    editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
    liveEditor = editor;

    const findCitePos = () => {
      let found = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === CITATION_NODE) found = pos;
        return found < 0;
      });
      return found;
    };

    try {
      const initialPos = findCitePos();
      expect(initialPos).toBeGreaterThan(0);
      const citeNode = editor.state.doc.nodeAt(initialPos);
      expect(citeNode).not.toBeNull();
      let livePos = initialPos;

      const view = mounted;
      await act(() =>
        view.root.render(
          createElement(
            MindIdContext.Provider,
            { value: "mind-1" },
            createElement(CitationView, {
              node: citeNode,
              editor,
              getPos: () => livePos,
              deleteNode: () => undefined,
              updateAttributes: () => undefined,
              decorations: [],
            } as never),
          ),
        ),
      );
      const chip = view.container.querySelector('[data-testid="citation-chip"]');
      expect(chip).not.toBeNull();
      await act(async () => {
        chip?.dispatchEvent(new Event("click", { bubbles: true }));
        await Promise.resolve();
      });

      const button = view.container.querySelector('[data-testid="citation-use-document-wording"]');
      expect(button).not.toBeNull();

      // Shift the Citation forward in the document without re-rendering CitationView.
      const prefix = "Lead-in words. ";
      editor.view.dispatch(editor.state.tr.insert(1, editor.state.schema.text(prefix)));
      const shiftedPos = findCitePos();
      expect(shiftedPos).toBe(initialPos + prefix.length);
      livePos = shiftedPos;

      await act(async () => {
        button?.dispatchEvent(new Event("click", { bubbles: true }));
        await Promise.resolve();
      });

      expect(editor.state.doc.textContent).toContain(docWording);
      expect(editor.state.doc.textContent).not.toContain(answerWords);
      expect(editor.state.doc.nodeAt(shiftedPos)?.attrs.check).toBe("found");
    } finally {
      ydoc.destroy();
    }
  });

  // protects=MarginChecks targetAt and ScopePicker inNote guard out-of-range positions via resolveDocPos, throwing nothing and drawing nothing when given a position past doc.content.size (#1741); fails_when=doc.resolve(pos) throws RangeError on a position past the end
  test("MarginChecks targetAt and ScopePicker inNote guard positions past doc.content.size with no throw and nothing drawn (#1741)", async () => {
    mounted = mountViewerDom(() => ({ status: 200, bytes: new Uint8Array() }), {
      listConversations: () => Promise.resolve([]),
      listAgentRequests: () => Promise.resolve([]),
      listRunningChecks: () => Promise.resolve([]),
    });
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: {
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        ready: Promise.resolve(),
        status: "loaded",
      },
    });
    vi.stubGlobal("getComputedStyle", () => ({
      fontStyle: "",
      fontWeight: "",
      fontSize: "",
      fontFamily: "",
      getPropertyValue: () => "12px",
    }));
    vi.stubGlobal("requestAnimationFrame", () => 0);

    let onMutate: MutationCallback | null = null;
    class CapturingMutationObserver {
      constructor(callback: MutationCallback) {
        onMutate = callback;
      }
      observe() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    }
    vi.stubGlobal("MutationObserver", CapturingMutationObserver);

    const { useAppStore } = await import("../../src/renderer/src/store");
    useAppStore.setState({
      status: { kind: "ready" },
      documents: [],
      library: null,
      minds: [],
      keptCitationTexts: [],
    } as never);
    const { ClaimChecks } = await import("../../src/renderer/src/editor/claimChecks");
    const marginChecksPath = "../../src/renderer/src/editor/MarginChecks";
    const { MarginChecks }: { MarginChecks: ComponentType<Record<string, unknown>> } = await import(
      marginChecksPath
    );
    const { inNote, ScopePicker, scopePickerAllows } = await import(
      "../../src/renderer/src/editor/ScopePicker"
    );

    const editorHost = document.createElement("div");
    document.body.append(editorHost);
    const editor = new Editor({
      element: editorHost,
      extensions: [...noteExtensions(), ClaimChecks, ScopePicker],
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Short note." }] }],
      },
    });
    liveEditor = editor;
    const end = editor.state.doc.content.size;
    const pastEnd = end + 50;

    // MarginChecks targetAt: out-of-range returns null without throwing.
    expect(marginTargetAt(editor, end)).toBeNull();
    expect(marginTargetAt(editor, pastEnd)).toBeNull();
    expect(marginTargetAt(editor, -1)).toBeNull();

    // Mounted MarginChecks survives a DOM mutation whose posAtDOM returns past doc.content.size and draws nothing.
    const ydoc = new Y.Doc();
    try {
      const caught: Error[] = [];
      const view = mounted;
      await act(() =>
        view.root.render(
          createElement(
            TestBoundary,
            { onError: (error) => caught.push(error) },
            createElement(MarginChecks, { editor, mind: { id: "mind-1", doc: ydoc } }),
          ),
        ),
      );
      expect(caught).toEqual([]);
      expect(onMutate).not.toBeNull();

      editor.view.posAtDOM = () => pastEnd;
      const para = editor.view.dom.querySelector("p");
      expect(para).not.toBeNull();
      expect(() =>
        onMutate?.(
          [{ type: "characterData", target: para } as unknown as MutationRecord],
          {} as MutationObserver,
        ),
      ).not.toThrow();
      expect(view.container.querySelectorAll(".margin-checks button")).toHaveLength(0);

      // ScopePicker inNote & allow: valid interior position is true, end and past-end return false with no throw and nothing drawn.
      expect(inNote(editor.state, 2)).toBe(true);
      expect(inNote(editor.state, end)).toBe(false);
      expect(inNote(editor.state, pastEnd)).toBe(false);
      expect(inNote(editor.state, -1)).toBe(false);
      expect(scopePickerAllows(editor, editor.state, pastEnd)).toBe(false);
      expect(scopePickerAllows(editor, editor.state, end)).toBe(false);
      expect(document.querySelector('[data-testid="scope-picker"]')).toBeNull();
    } finally {
      ydoc.destroy();
      editorHost.remove();
    }
  });
});
