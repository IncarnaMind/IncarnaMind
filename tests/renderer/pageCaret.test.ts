import { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { DOMParser } from "linkedom";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { PageCaret } from "../../src/renderer/src/editor/pageCaret";
import { editorExtensions } from "../helpers/editor";

/*
 * A key pressed at once after a click into selected words (#3414): Chrome sends the key before
 * it tells the editor where the click left the caret, so the editor reads the page's caret first.
 */

function domDocument() {
  const page = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  Object.defineProperty(page, "styleSheets", { value: [] });
  Object.defineProperty(page, "implementation", { value: { createHTMLDocument: domDocument } });
  return page;
}
const page = domDocument();
Object.assign(globalThis, {
  window: page.defaultView,
  document: page,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
});

const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  vi.unstubAllGlobals();
});

const LINE = "The island routes sail every hour from the outer harbour pier.";

/** A Note of one line, its match selected as find leaves it, and the page showing a caret at `at`. */
function clickedInto(at: number | null, lines = [LINE], syncOnCollapse = false) {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [...editorExtensions(), PageCaret],
    content: {
      type: "doc",
      content: lines.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
    },
  });
  editors.push(editor);
  const from = 1 + LINE.indexOf("outer");
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, from + 18)),
  );
  let text: Node | null = editor.view.dom.querySelector("p")?.firstChild ?? null;
  Object.defineProperty(editor.view, "hasFocus", { value: () => true });
  Object.defineProperty(editor.view.dom.ownerDocument, "getSelection", {
    configurable: true,
    // The page's selection as the click left it; drawing the editor's onto it changes nothing.
    value: () => ({
      get isCollapsed() {
        return at !== null;
      },
      get focusNode() {
        return text;
      },
      get focusOffset() {
        return at ?? 0;
      },
      get anchorNode() {
        return text;
      },
      modify(_alter: string, direction: string, granularity: string) {
        const first = direction === "left" || direction === "backward";
        if (granularity === "documentboundary") {
          const block = first
            ? editor.view.dom.firstElementChild
            : editor.view.dom.lastElementChild;
          text = block?.firstChild ?? null;
        }
        at = first ? 0 : (text?.textContent?.length ?? 0);
      },
      rangeCount: 0,
      collapse(node: Node, offset: number) {
        if (!syncOnCollapse) return;
        text = node;
        at = offset;
      },
      extend() {},
      addRange() {},
      removeAllRanges() {},
      setBaseAndExtent(an: Node, ao: number, fn: Node, fo: number) {
        if (!syncOnCollapse || an !== fn || ao !== fo) return;
        text = fn;
        at = fo;
      },
    }),
  });
  return editor;
}

type Modifiers = Partial<
  Pick<KeyboardEvent, "shiftKey" | "altKey" | "ctrlKey" | "metaKey" | "isComposing">
>;
function press(editor: Editor, key: string, modifiers: Modifiers = {}): void {
  const event = {
    key,
    keyCode: 0,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: key === "k",
    ...modifiers,
    preventDefault: () => undefined,
  } as unknown as KeyboardEvent;
  editor.state.plugins.some(
    (plugin) => plugin.props.handleKeyDown?.call(plugin, editor.view, event) === true,
  );
}

test("a key right after a click into selected words acts at the caret the click left", () => {
  const caret = LINE.indexOf("harbour");
  const editor = clickedInto(caret);
  press(editor, "k");
  expect(editor.state.selection.empty).toBe(true);
  expect(editor.state.selection.from).toBe(1 + caret);
});

test("words the page shows selected stay selected", () => {
  const editor = clickedInto(null);
  const before = editor.state.selection;
  press(editor, "k");
  expect(editor.state.selection.eq(before)).toBe(true);
});

test("after Select All collapses at the end, the next key uses the page's caret", () => {
  const editor = clickedInto(LINE.length);
  editor.commands.selectAll();
  press(editor, "k");
  expect(editor.state.selection.empty).toBe(true);
  expect(editor.state.selection.from).toBe(1 + LINE.length);
});

test("Enter after a native move to the end keeps the paragraph above the new line", () => {
  const editor = clickedInto(LINE.length);
  editor.commands.setTextSelection(1);
  press(editor, "Enter");
  expect(editor.state.doc.children.map((block) => block.textContent)).toEqual([LINE, ""]);
});

test.each([
  ["ArrowLeft", 1, ["", LINE]],
  ["ArrowRight", LINE.length + 1, [LINE, ""]],
] as const)(
  "after Select All, %s commits the browser’s caret before Enter",
  (key, at, paragraphs) => {
    const editor = clickedInto(null);
    editor.commands.selectAll();
    press(editor, key);
    expect(editor.state.selection.empty).toBe(true);
    expect(editor.state.selection.from).toBe(at);
    press(editor, "Enter");
    expect(editor.state.doc.children.map((node) => node.textContent)).toEqual(paragraphs);
  },
);

test("Shift and an arrow leave extending the selection to the browser", () => {
  const editor = clickedInto(null);
  editor.commands.selectAll();
  const before = editor.state.selection;
  press(editor, "ArrowRight", { shiftKey: true });
  expect(editor.state.selection.eq(before)).toBe(true);
});

test.each([
  ["MacIntel", "ArrowDown", "ArrowUp", { metaKey: true }],
  ["Linux x86_64", "End", "Home", { ctrlKey: true }],
  ["Win32", "End", "Home", { ctrlKey: true }],
] as const)(
  "a newly focused %s editor keeps the document-edge move before Enter",
  (platform, end, home, modifiers) => {
    const last = "第二段。";
    const editor = clickedInto(0, [LINE, last], true);
    vi.stubGlobal("navigator", { platform });
    editor.commands.setTextSelection(1);
    press(editor, end, modifiers);
    expect(editor.state.selection.from).toBe(editor.state.doc.content.size - 1);
    press(editor, "Enter");
    expect(editor.state.doc.children.map((node) => node.textContent)).toEqual([LINE, last, ""]);
    press(editor, home, modifiers);
    expect(editor.state.selection.from).toBe(1);
  },
);

test("only a handled move to a different document edge requests scrolling", () => {
  const editor = clickedInto(LINE.indexOf("outer"));
  vi.stubGlobal("navigator", { platform: "Linux x86_64", userAgent: "" });
  const scrolls = vi.fn();
  editor.on("transaction", ({ transaction }) => {
    if (transaction.scrolledIntoView) scrolls();
  });
  press(editor, "k");
  expect(scrolls).not.toHaveBeenCalled();
  press(editor, "End", { ctrlKey: true });
  expect(scrolls).toHaveBeenCalledTimes(1);
  press(editor, "End", { ctrlKey: true });
  expect(scrolls).toHaveBeenCalledTimes(1);
});

test.each([
  ["MacIntel", "End", { ctrlKey: true }],
  ["Linux x86_64", "ArrowDown", { metaKey: true }],
  ["Win32", "End", { ctrlKey: true, shiftKey: true }],
  ["MacIntel", "ArrowDown", { metaKey: true, altKey: true }],
  ["MacIntel", "ArrowDown", { metaKey: true, ctrlKey: true }],
  ["Linux x86_64", "End", { ctrlKey: true, isComposing: true }],
] as const)(
  "%s leaves %s with unmatched modifiers or composition to the host",
  (platform, key, modifiers) => {
    const editor = clickedInto(0);
    vi.stubGlobal("navigator", { platform });
    editor.commands.setTextSelection(1);
    press(editor, key, modifiers);
    expect(editor.state.selection.from).toBe(1);
  },
);

test("a document-edge shortcut preserves a selected node and leaves selected text to the browser", () => {
  const editor = clickedInto(null);
  vi.stubGlobal("navigator", { platform: "MacIntel" });
  const selections = [editor.state.selection, new NodeSelection(editor.state.doc.resolve(0))];
  for (const selection of selections) {
    editor.view.dispatch(editor.state.tr.setSelection(selection));
    press(editor, "ArrowDown", { metaKey: true });
    expect(editor.state.selection.eq(selection)).toBe(true);
  }
});

test("Shift+ArrowLeft pressed as the Note takes the focus back keeps the letter it selected (#1741)", () => {
  vi.useFakeTimers();
  // On the page: ProseMirror reads no selection for an editor that isn't.
  const element = document.body.appendChild(document.createElement("div"));
  const editor = new Editor({
    element,
    extensions: [...editorExtensions(), PageCaret],
    content: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Spring tides" }] }],
    },
  });
  editors.push(editor);
  // The tasks the browser runs once a key is done, before any timer that is due.
  const userBlocking: (() => void)[] = [];
  vi.stubGlobal("scheduler", {
    postTask: (callback: () => void) => {
      userBlocking.push(callback);
      return Promise.resolve();
    },
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    element.remove();
  });
  // The page's selection, which the editor draws onto and the test moves as Chrome does on a key.
  const text = editor.view.dom.querySelector("p")?.firstChild ?? null;
  const shown = { anchorNode: text, anchorOffset: 0, focusNode: text, focusOffset: 0 };
  Object.defineProperty(editor.view.dom.ownerDocument, "getSelection", {
    configurable: true,
    value: () => ({
      ...shown,
      get isCollapsed() {
        return shown.anchorNode === shown.focusNode && shown.anchorOffset === shown.focusOffset;
      },
      rangeCount: 1,
      collapse(node: Node, offset: number) {
        Object.assign(shown, { anchorNode: node, anchorOffset: offset });
        Object.assign(shown, { focusNode: node, focusOffset: offset });
      },
      extend(node: Node, offset: number) {
        Object.assign(shown, { focusNode: node, focusOffset: offset });
      },
      addRange() {},
      removeAllRanges() {},
    }),
  });
  Object.assign(page.defaultView as object, { Selection: class {} });
  Object.defineProperty(editor.view, "hasFocus", { value: () => true });
  editor.commands.setTextSelection(13);
  // What the editor does once made, such as giving its blocks their ids, is over by then.
  vi.runAllTimers();

  editor.view.dom.dispatchEvent(new (page.defaultView as typeof globalThis).Event("focus"));
  press(editor, "ArrowLeft", { shiftKey: true });
  // Chrome extends the page's selection, and reports it only after the editor's 20 ms focus check.
  shown.focusOffset = 11;
  for (const task of userBlocking.splice(0)) task();
  vi.advanceTimersByTime(20);
  expect([editor.state.selection.anchor, editor.state.selection.head]).toEqual([13, 12]);
  expect(shown.focusOffset).toBe(11);
});

test("clicking into selected words right after focus returns keeps the caret through ProseMirror's 20 ms focus check (#1741)", () => {
  vi.useFakeTimers();
  const element = document.body.appendChild(document.createElement("div"));
  const editor = new Editor({
    element,
    extensions: [...editorExtensions(), PageCaret],
    content: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: LINE }] }],
    },
  });
  editors.push(editor);
  const userBlocking: (() => void)[] = [];
  vi.stubGlobal("scheduler", {
    postTask: (callback: () => void) => {
      userBlocking.push(callback);
      return Promise.resolve();
    },
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    element.remove();
  });
  const text = editor.view.dom.querySelector("p")?.firstChild ?? null;
  const from = LINE.indexOf("outer");
  const to = from + "outer harbour pier".length;
  const caret = LINE.indexOf("harbour") + 3;
  const shown = { anchorNode: text, anchorOffset: from, focusNode: text, focusOffset: to };
  Object.defineProperty(editor.view.dom.ownerDocument, "getSelection", {
    configurable: true,
    value: () => ({
      ...shown,
      get isCollapsed() {
        return shown.anchorNode === shown.focusNode && shown.anchorOffset === shown.focusOffset;
      },
      rangeCount: 1,
      collapse(node: Node, offset: number) {
        Object.assign(shown, { anchorNode: node, anchorOffset: offset });
        Object.assign(shown, { focusNode: node, focusOffset: offset });
      },
      extend(node: Node, offset: number) {
        Object.assign(shown, { focusNode: node, focusOffset: offset });
      },
      addRange() {},
      removeAllRanges() {},
    }),
  });
  Object.assign(page.defaultView as object, { Selection: class {} });
  Object.defineProperty(editor.view, "hasFocus", { value: () => true });
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1 + from, 1 + to)),
  );
  vi.runAllTimers();

  // Esc from Find returns focus with the match selected, starting ProseMirror's 20 ms focus check.
  editor.view.dom.dispatchEvent(new (page.defaultView as typeof globalThis).Event("focus"));
  // A click into the match fires mouseup and collapses the page's selection before selectionchange.
  editor.view.dom.dispatchEvent(new (page.defaultView as typeof globalThis).Event("mouseup"));
  shown.anchorOffset = caret;
  shown.focusOffset = caret;
  for (const task of userBlocking.splice(0)) task();
  vi.advanceTimersByTime(20);
  expect(editor.state.selection.empty).toBe(true);
  expect(editor.state.selection.from).toBe(1 + caret);
  expect(shown.anchorOffset).toBe(caret);
  expect(shown.focusOffset).toBe(caret);
});

test.each(["event", "view.focus"] as const)(
  "End pressed after a focus dispatch slower than 1 ms stays at the end through ProseMirror's 20 ms focus check (%s)",
  async (how) => {
    vi.useFakeTimers();
    const element = document.body.appendChild(document.createElement("div"));
    const editor = new Editor({
      element,
      extensions: [...editorExtensions(), PageCaret],
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: LINE }] }],
      },
    });
    editors.push(editor);
    const userBlocking: (() => void)[] = [];
    vi.stubGlobal("scheduler", {
      postTask: (callback: () => void) => {
        userBlocking.push(callback);
        return Promise.resolve();
      },
    });
    onTestFinished(() => {
      vi.unstubAllGlobals();
      vi.useRealTimers();
      element.remove();
    });
    const text = editor.view.dom.querySelector("p")?.firstChild ?? null;
    const clickAt = LINE.indexOf("harbour");
    const shown = {
      anchorNode: text,
      anchorOffset: clickAt,
      focusNode: text,
      focusOffset: clickAt,
    };
    Object.defineProperty(editor.view.dom.ownerDocument, "getSelection", {
      configurable: true,
      value: () => ({
        ...shown,
        get isCollapsed() {
          return shown.anchorNode === shown.focusNode && shown.anchorOffset === shown.focusOffset;
        },
        rangeCount: 1,
        collapse(node: Node, offset: number) {
          Object.assign(shown, { anchorNode: node, anchorOffset: offset });
          Object.assign(shown, { focusNode: node, focusOffset: offset });
        },
        extend(node: Node, offset: number) {
          Object.assign(shown, { focusNode: node, focusOffset: offset });
        },
        addRange() {},
        removeAllRanges() {},
      }),
    });
    Object.assign(page.defaultView as object, { Selection: class {} });
    Object.defineProperty(editor.view, "hasFocus", { value: () => true });
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1 + clickAt)),
    );
    vi.runAllTimers();

    // Tiptap's focus transaction runs between PageCaret's focus handler and ProseMirror's own:
    // taking more than 1 ms here must not let PageCaret's clearing timer beat ProseMirror's 20 ms check.
    editor.on("transaction", ({ transaction }) => {
      if (transaction.getMeta("focus")) vi.advanceTimersByTime(5);
    });
    const EventCtor = page.defaultView as typeof globalThis;
    if (how === "view.focus") {
      Object.defineProperty(editor.view.dom, "focus", {
        configurable: true,
        value: () => editor.view.dom.dispatchEvent(new EventCtor.Event("focus")),
      });
      editor.view.focus();
    } else {
      editor.view.dom.dispatchEvent(new EventCtor.Event("focus"));
    }
    await Promise.resolve();
    // 21 ms since PageCaret's focus handler ran, 16 ms since ProseMirror set its 20 ms check.
    vi.advanceTimersByTime(16);
    press(editor, "End");
    shown.anchorOffset = LINE.length;
    shown.focusOffset = LINE.length;
    for (const task of userBlocking.splice(0)) task();
    // ProseMirror's 20 ms focus check now runs: it must see the End caret, not snap back to clickAt.
    vi.advanceTimersByTime(4);
    expect(editor.state.selection.from).toBe(1 + LINE.length);
    expect(shown.anchorOffset).toBe(LINE.length);
    expect(shown.focusOffset).toBe(LINE.length);
    // 1 ms later PageCaret's window ends, so later keys do not schedule extra flushes.
    vi.advanceTimersByTime(1);
    press(editor, "ArrowLeft");
    expect(userBlocking).toHaveLength(0);
  },
);

test("a second focus clears the first clearing timer, and destroying the editor cancels a pending one", async () => {
  vi.useFakeTimers();
  const element = document.body.appendChild(document.createElement("div"));
  const editor = new Editor({
    element,
    extensions: [...editorExtensions(), PageCaret],
    content: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: LINE }] }],
    },
  });
  editors.push(editor);
  const userBlocking: (() => void)[] = [];
  vi.stubGlobal("scheduler", {
    postTask: (callback: () => void) => {
      userBlocking.push(callback);
      return Promise.resolve();
    },
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    element.remove();
  });
  const EventCtor = page.defaultView as typeof globalThis;
  Object.defineProperty(editor.view, "hasFocus", { value: () => true });
  vi.runAllTimers();

  editor.view.dom.dispatchEvent(new EventCtor.Event("focus"));
  await Promise.resolve();
  vi.advanceTimersByTime(15);
  editor.view.dom.dispatchEvent(new EventCtor.Event("blur"));
  editor.view.dom.dispatchEvent(new EventCtor.Event("focus"));
  await Promise.resolve();
  // Past the first focus's 21 ms timer, still inside the second focus's 21 ms window.
  vi.advanceTimersByTime(10);
  press(editor, "End");
  expect(userBlocking.splice(0)).toHaveLength(1);
  // Destroying while a clearing timer is still pending cancels it cleanly.
  editor.destroy();
  vi.advanceTimersByTime(30);
});

test.each([
  ["Linux x86_64", "End", "Home", { ctrlKey: true }],
  ["MacIntel", "ArrowDown", "ArrowUp", { metaKey: true }],
] as const)(
  "%s document-edge shortcut reaches the last and first cell of a Note ending in a table (#4838)",
  (platform, end, home, modifiers) => {
    const editor = new Editor({
      element: document.createElement("div"),
      extensions: [...editorExtensions(), PageCaret],
      content: {
        type: "doc",
        content: [
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableHeader",
                    content: [{ type: "paragraph", content: [{ type: "text", text: "Quarter" }] }],
                  },
                  {
                    type: "tableHeader",
                    content: [{ type: "paragraph", content: [{ type: "text", text: "2025" }] }],
                  },
                ],
              },
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableCell",
                    content: [{ type: "paragraph", content: [{ type: "text", text: "Q4" }] }],
                  },
                  {
                    type: "tableCell",
                    content: [{ type: "paragraph", content: [{ type: "text", text: "401.2" }] }],
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    editors.push(editor);
    vi.stubGlobal("navigator", { platform });
    Object.defineProperty(editor.view, "hasFocus", { value: () => true });

    const wrapper = editor.view.dom.querySelector(".tableWrapper");
    const firstText = editor.view.dom.querySelector("th p")?.firstChild ?? null;
    expect(wrapper).not.toBeNull();
    expect(firstText).not.toBeNull();

    // Match Chromium: Selection.modify(documentboundary) on a trailing table lands on .tableWrapper
    // offset 1 (outside any cell), where ProseMirror's posAtDOM returns 1 (start of the table).
    const shown: {
      anchorNode: Node | null;
      anchorOffset: number;
      focusNode: Node | null;
      focusOffset: number;
    } = {
      anchorNode: firstText,
      anchorOffset: 0,
      focusNode: firstText,
      focusOffset: 0,
    };
    Object.defineProperty(editor.view.dom.ownerDocument, "getSelection", {
      configurable: true,
      value: () => ({
        ...shown,
        get isCollapsed() {
          return shown.anchorNode === shown.focusNode && shown.anchorOffset === shown.focusOffset;
        },
        modify(_alter: string, direction: string, granularity: string) {
          if (granularity === "documentboundary" && wrapper) {
            const offset = direction === "forward" ? wrapper.childNodes.length : 0;
            Object.assign(shown, {
              anchorNode: wrapper,
              anchorOffset: offset,
              focusNode: wrapper,
              focusOffset: offset,
            });
          }
        },
        rangeCount: 1,
        collapse(node: Node, offset: number) {
          Object.assign(shown, {
            anchorNode: node,
            anchorOffset: offset,
            focusNode: node,
            focusOffset: offset,
          });
        },
        extend() {},
        addRange() {},
        removeAllRanges() {},
        setBaseAndExtent(an: Node, ao: number, fn: Node, fo: number) {
          Object.assign(shown, {
            anchorNode: an,
            anchorOffset: ao,
            focusNode: fn,
            focusOffset: fo,
          });
        },
      }),
    });

    const firstCellPos = editor.state.selection.from;
    press(editor, end, modifiers);
    expect(editor.state.selection.$from.parent.textContent).toBe("401.2");
    expect(editor.state.selection.from).toBeGreaterThan(firstCellPos);

    press(editor, home, modifiers);
    expect(editor.state.selection.$from.parent.textContent).toBe("Quarter");
    expect(editor.state.selection.from).toBe(firstCellPos);
  },
);

const NON_TEXT_BLOCKS: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ["picture", { type: "picture", attrs: { src: "data:image/png;base64,AA==", alt: "chart" } }],
  ["chart", { type: "chart", attrs: { title: "Revenue", kind: "bar", data: null } }],
  ["blockMath", { type: "blockMath", attrs: { latex: "x^2" } }],
  ["horizontalRule", { type: "horizontalRule" }],
  ["tableOfContents", { type: "tableOfContents" }],
  ["wordBlock", { type: "wordBlock", attrs: { kind: "sdt", label: "Word block" } }],
];

test.each(NON_TEXT_BLOCKS)(
  "document-edge keys place a gap cursor outside a %s Block so typing adds a paragraph without replacing it (#4838)",
  (kind, block) => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64", userAgent: "" });

    // Trailing Block: Ctrl+End places a gap cursor after it; typing "x" appends a paragraph.
    const trailing = new Editor({
      element: document.createElement("div"),
      extensions: [...noteExtensions({ uniqueIds: false }), PageCaret],
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "before" }] }, block],
      },
    });
    editors.push(trailing);
    Object.defineProperty(trailing.view, "hasFocus", { value: () => true });
    trailing.commands.setTextSelection(1);
    press(trailing, "End", { ctrlKey: true });
    expect(trailing.state.selection instanceof NodeSelection).toBe(false);
    expect(trailing.state.selection.toJSON()).toEqual({
      type: "gapcursor",
      pos: trailing.state.doc.content.size,
    });
    trailing.view.dispatch(trailing.state.tr.insertText("x"));
    expect(trailing.state.doc.children.map((node) => node.type.name)).toEqual([
      "paragraph",
      kind,
      "paragraph",
    ]);
    expect(trailing.state.doc.lastChild?.textContent).toBe("x");

    // Leading Block: Ctrl+Home places a gap cursor before it; typing "x" prepends a paragraph.
    const leading = new Editor({
      element: document.createElement("div"),
      extensions: [...noteExtensions({ uniqueIds: false }), PageCaret],
      content: {
        type: "doc",
        content: [block, { type: "paragraph", content: [{ type: "text", text: "after" }] }],
      },
    });
    editors.push(leading);
    Object.defineProperty(leading.view, "hasFocus", { value: () => true });
    leading.commands.setTextSelection(leading.state.doc.content.size - 1);
    press(leading, "Home", { ctrlKey: true });
    expect(leading.state.selection instanceof NodeSelection).toBe(false);
    expect(leading.state.selection.toJSON()).toEqual({ type: "gapcursor", pos: 0 });
    leading.view.dispatch(leading.state.tr.insertText("x"));
    expect(leading.state.doc.children.map((node) => node.type.name)).toEqual([
      "paragraph",
      kind,
      "paragraph",
    ]);
    expect(leading.state.doc.firstChild?.textContent).toBe("x");
  },
);

test("without GapCursor, document-edge keys fall back to the nearest text and never select a non-text Block (#4838)", () => {
  vi.stubGlobal("navigator", { platform: "Linux x86_64", userAgent: "" });
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [
      ...noteExtensions({ uniqueIds: false }).filter((ext) => ext.name !== "gapcursor"),
      PageCaret,
    ],
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "before" }] },
        { type: "horizontalRule" },
      ],
    },
  });
  editors.push(editor);
  Object.defineProperty(editor.view, "hasFocus", { value: () => true });
  // Simulate an editor without the gapCursor plugin (`createSelectionBetween` absent).
  Object.defineProperty(editor.view, "someProp", { value: () => undefined });
  editor.commands.setTextSelection(1);
  press(editor, "End", { ctrlKey: true });
  expect(editor.state.selection instanceof NodeSelection).toBe(false);
  expect(editor.state.selection.$from.parent.textContent).toBe("before");
  editor.view.dispatch(editor.state.tr.insertText("x"));
  expect(editor.state.doc.children.map((node) => node.type.name)).toEqual([
    "paragraph",
    "horizontalRule",
  ]);
  expect(editor.state.doc.firstChild?.textContent).toBe("beforex");
});

test("a key after clicking text while a picture holds NodeSelection moves the caret into the clicked text, while other clicks do not disturb selection", () => {
  const element = document.body.appendChild(document.createElement("div"));
  onTestFinished(() => element.remove());
  const editor = new Editor({
    element,
    extensions: [...noteExtensions({ uniqueIds: false }), PageCaret],
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Before picture." }] },
        {
          type: "picture",
          attrs: { src: "data:image/png;base64,AA==", alt: "Diagram" },
        },
        { type: "paragraph", content: [{ type: "text", text: "After picture." }] },
      ],
    },
  });
  editors.push(editor);
  Object.defineProperty(editor.view, "hasFocus", { value: () => true });

  const paragraph = editor.view.dom.querySelector("p");
  const textNode = paragraph?.firstChild ?? null;
  expect(textNode).not.toBeNull();
  let domAnchorNode: Node | null = editor.view.dom;
  let domAnchorOffset = 1;
  let domFocusNode: Node | null = editor.view.dom;
  let domFocusOffset = 2;
  Object.defineProperty(editor.view.dom.ownerDocument, "getSelection", {
    configurable: true,
    value: () => ({
      get isCollapsed() {
        return domAnchorNode === domFocusNode && domAnchorOffset === domFocusOffset;
      },
      get anchorNode() {
        return domAnchorNode;
      },
      get anchorOffset() {
        return domAnchorOffset;
      },
      get focusNode() {
        return domFocusNode;
      },
      get focusOffset() {
        return domFocusOffset;
      },
      rangeCount: 1,
      collapse() {},
      extend() {},
      addRange() {},
      removeAllRanges() {},
      setBaseAndExtent() {},
    }),
  });

  const dispatchMouseUp = (target: Node | null) => {
    const event = { target } as unknown as MouseEvent;
    editor.view.someProp("handleDOMEvents", (handlers) => handlers.mouseup?.(editor.view, event));
  };

  let picPos = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "picture") picPos = pos;
  });
  expect(picPos).toBeGreaterThan(0);

  // 1. Negative case: plain TextSelection click followed by ArrowRight does not force-flush domObserver.
  const observer = (editor.view as unknown as { domObserver: { forceFlush(): void } }).domObserver;
  const forceFlush = vi.spyOn(observer, "forceFlush");
  domAnchorNode = textNode;
  domAnchorOffset = 0;
  domFocusNode = textNode;
  domFocusOffset = 0;
  editor.commands.setTextSelection(1);
  dispatchMouseUp(paragraph);
  press(editor, "ArrowRight");
  expect(forceFlush).not.toHaveBeenCalled();

  // 2. Negative case: clicking on the selected picture itself keeps the picture's NodeSelection.
  domAnchorNode = editor.view.dom;
  domAnchorOffset = 1;
  domFocusNode = editor.view.dom;
  domFocusOffset = 2;
  editor.view.dispatch(
    editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, picPos)),
  );
  const picDom = editor.view.nodeDOM(picPos);
  dispatchMouseUp(picDom);
  press(editor, "ArrowRight");
  expect(forceFlush).not.toHaveBeenCalled();
  expect(editor.state.selection).toBeInstanceOf(NodeSelection);
  expect(editor.state.selection.from).toBe(picPos);

  // 3. Positive case: picture holds NodeSelection, then user clicks into "Before picture." at offset 2
  // so the DOM caret moves before selectionchange reaches ProseMirror; pressing a key reads that caret.
  domAnchorNode = editor.view.dom;
  domAnchorOffset = 1;
  domFocusNode = editor.view.dom;
  domFocusOffset = 2;
  editor.view.dispatch(
    editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, picPos)),
  );
  expect(editor.state.selection).toBeInstanceOf(NodeSelection);
  domAnchorNode = textNode;
  domAnchorOffset = 2;
  domFocusNode = textNode;
  domFocusOffset = 2;
  dispatchMouseUp(paragraph);
  press(editor, "Home");
  expect(editor.state.selection).toBeInstanceOf(TextSelection);
  expect(editor.state.selection.from).toBe(1 + 2);
  editor.view.dispatch(editor.state.tr.insertText("X"));
  expect(editor.state.doc.firstChild?.textContent).toBe("BeXfore picture.");
  expect(editor.state.doc.child(1).type.name).toBe("picture");
});
