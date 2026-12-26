/**
 * What a copy of a Note leaves on the clipboard for other apps (#5017): only what the page shows,
 * while a paste, a cut and a drag into a Note still bring its Citations and their checks.
 */
import { type Editor, type JSONContent, Editor as TiptapEditor } from "@tiptap/core";
import { beforeAll, describe, expect, onTestFinished, test, vi } from "vitest";
import { CITATION_NODE } from "../../src/core/api";
import { CopyCitations } from "../../src/renderer/src/editor/copyCitations";
import { NOTE_HTML_TYPE, shownHtml } from "../../src/renderer/src/editor/noteClipboard";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { clipboardData, installDom } from "../helpers/clipboard";

vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: {
    getState: () => ({
      library: { groups: [], documentWalls: {} },
      documents: [{ id: "doc-lease", name: "Lease agreement", contentHash: "hash-lease" }],
      minds: [],
      keptCitationTexts: [],
      settings: { language: "en", user: { authorName: null } },
      reportError: vi.fn(),
    }),
  },
}));
vi.mock("../../src/renderer/src/core", () => ({ core: {} }));

beforeAll(() => {
  installDom();
  vi.stubGlobal(
    "MutationObserver",
    class {
      observe() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
  );
});

const QUOTE = "The rent is 1,200 a month.";
const CITED = {
  type: CITATION_NODE,
  attrs: {
    id: "citation-1",
    passageId: "passage-9",
    documentId: "doc-lease",
    documentName: "Lease agreement",
    contentHash: "hash-lease",
    pageFrom: 2,
    pageTo: 2,
    location: { kind: "page", from: 2, to: 2 },
    quote: QUOTE,
    check: "found",
    verdict: "The lease gives the same rent.",
  },
};

function noteOf(...content: JSONContent[]): Editor {
  const editor = new TiptapEditor({
    element: document.createElement("div"),
    enableCoreExtensions: { clipboardTextSerializer: false },
    editorProps: { handleScrollToSelection: () => true },
    extensions: [...noteExtensions(), CopyCitations],
    content: { type: "doc", content },
  });
  onTestFinished(() => editor.destroy());
  return editor;
}

const words = (text: string): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
const cited = (): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text: "Rent stays at 1,200 " }, CITED],
});

function fire(editor: Editor, type: string, data: ReturnType<typeof clipboardData>): void {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  const held = type === "drop" || type === "dragstart" ? "dataTransfer" : "clipboardData";
  Object.defineProperties(event, {
    [held]: { value: data },
    clientX: { value: 1 },
    clientY: { value: 1 },
  });
  editor.view.dom.dispatchEvent(event);
}

const citationsOf = (editor: Editor) => {
  const found: Record<string, unknown>[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === CITATION_NODE) found.push(node.attrs);
  });
  return found;
};

const KEPT = { documentId: "doc-lease", quote: QUOTE, check: "found", passageId: "passage-9" };

function expectOnlyShown(html: string): void {
  expect(html).toContain("Rent stays at 1,200");
  expect(html).toContain("Lease agreement, p. 2");
  for (const hidden of ["data-", QUOTE, "doc-lease", "passage-9", "hash-lease", "same rent"]) {
    expect(html).not.toContain(hidden);
  }
}

describe("a copy of a Note with a Citation", () => {
  // protects=pasted into a mail or a web page, a copy holds no quote, id or check result, and pasted into another Note it is a checked Citation; fails_when=text/html carries any of them, or the Citation is lost between Notes
  test("shows other apps the footnote only, and gives another Note the Citation", () => {
    const from = noteOf(cited());
    from.commands.selectAll();
    const data = clipboardData();
    fire(from, "copy", data);
    expectOnlyShown(data.getData("text/html"));
    expect(data.getData("text/html")).toContain("<![if !supportFootnotes]>");
    expect(data.getData(NOTE_HTML_TYPE)).toContain(QUOTE);

    const to = noteOf(words(""));
    fire(to, "paste", data);
    expect(citationsOf(to)).toEqual([expect.objectContaining(KEPT)]);
    expect(to.getText().trim()).toBe("Rent stays at 1,200 [Lease agreement, p. 2]");
  });

  test("cut and pasted in its own Note keeps its Citation", () => {
    const editor = noteOf(cited(), words("The end."));
    editor.commands.setTextSelection({ from: 1, to: editor.state.doc.child(0).nodeSize - 1 });
    const data = clipboardData();
    fire(editor, "cut", data);
    expect(citationsOf(editor)).toHaveLength(0);
    expectOnlyShown(data.getData("text/html"));
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    fire(editor, "paste", data);
    expect(citationsOf(editor)).toEqual([expect.objectContaining(KEPT)]);
  });

  test("dragged out, it shows other apps the same, and dropped in another Note keeps its Citation", () => {
    const from = noteOf(cited());
    from.commands.selectAll();
    from.view.posAtCoords = () => ({ pos: 2, inside: 0 });
    const data = clipboardData();
    fire(from, "dragstart", data);
    expectOnlyShown(data.getData("text/html"));

    const to = noteOf(words("Notes"));
    to.view.posAtCoords = () => ({ pos: 1, inside: 0 });
    fire(to, "drop", data);
    expect(citationsOf(to)).toEqual([expect.objectContaining(KEPT)]);
  });

  // protects=a paste never brings a Citation an earlier paste offered; fails_when=HTML from another app, or a paste as plain text, makes a Citation of the last Note copy
  test("is not what a later paste from another app gives", () => {
    const from = noteOf(cited());
    from.commands.selectAll();
    const data = clipboardData();
    fire(from, "copy", data);
    const to = noteOf(words(""));
    fire(to, "paste", data);
    fire(to, "paste", clipboardData({ "text/html": "<p>From a mail</p>" }));
    expect(citationsOf(to)).toHaveLength(1);
    expect(to.getText()).toContain("From a mail");
  });
});

describe("what other apps are shown", () => {
  test("a table has plain borders, and its cells keep what they span", () => {
    const html = shownHtml(
      '<table data-id="t1" style="min-width: 50px"><tbody><tr data-row-height="20"><th colspan="2" colwidth="80">Year</th></tr><tr><td>2025</td><td style="text-align: right">12</td></tr></tbody></table>',
    );
    expect(html).toBe(
      '<table style="min-width: 50px; border-collapse: collapse"><tbody><tr><th style="border: 1px solid #000" colspan="2">Year</th></tr><tr><td style="border: 1px solid #000">2025</td><td style="text-align: right; border: 1px solid #000">12</td></tr></tbody></table>',
    );
  });

  test("a formula is its LaTeX, a link and a picture stay, and what the page hides goes", () => {
    const html = shownHtml(
      '<p id="b1" class="mind" data-id="b1">See <a href="https://example.org/a" target="_blank" rel="noopener">this</a> <span data-type="inline-math" data-latex="x^2"></span><img src="data:image/png;base64,AA" alt="A plot" data-type="picture" class="mind-picture"></p><div data-type="noteTab" hidden="">Appendix</div><span hidden data-incarnamind-figure-runs="[]"></span>',
    );
    expect(html).toBe(
      '<p>See <a href="https://example.org/a">this</a> $x^2$<img src="data:image/png;base64,AA" alt="A plot"></p>',
    );
  });

  // protects=#5134: done and open checklist items keep their state in text/html without form controls, while pasting into another Note keeps a real checklist with its ticks; fails_when=text/html carries <input type="checkbox"> or loses done vs open, or pasting between Notes loses the checklist
  test("a checklist carries ☒ and ☐ in HTML for other apps, and stays a checklist with ticks between Notes", () => {
    const from = noteOf({
      type: "taskList",
      content: [
        {
          type: "taskItem",
          attrs: { checked: true },
          content: [
            words("Done one"),
            {
              type: "taskList",
              content: [
                {
                  type: "taskItem",
                  attrs: { checked: false },
                  content: [words("Nested open")],
                },
              ],
            },
          ],
        },
        {
          type: "taskItem",
          attrs: { checked: false },
          content: [words("Open one")],
        },
      ],
    });
    from.commands.selectAll();
    const data = clipboardData();
    fire(from, "copy", data);

    const html = data.getData("text/html");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("<label");
    expect(html).toContain("☒ Done one");
    expect(html).toContain("☐ Nested open");
    expect(html).toContain("☐ Open one");
    expect(html).toContain("list-style-type: none");
    expect(data.getData("text/plain")).toBe("[x] Done one\n    [ ] Nested open\n[ ] Open one");

    const to = noteOf(words(""));
    fire(to, "paste", data);
    const items: { checked: boolean; text: string }[] = [];
    to.state.doc.descendants((node) => {
      if (node.type.name === "taskItem") {
        items.push({
          checked: node.attrs.checked === true,
          text: node.firstChild?.textContent ?? "",
        });
      }
    });
    expect(items).toEqual([
      { checked: true, text: "Done one" },
      { checked: false, text: "Nested open" },
      { checked: false, text: "Open one" },
    ]);
  });

  test("shownHtml formats done, open, formatted, and empty checklist items with ☒ and ☐", () => {
    const html = shownHtml(
      '<ul data-type="taskList"><li data-checked="true" data-type="taskItem"><label><input type="checkbox" checked="checked"><span></span></label><div><p><strong>Done</strong> item</p></div></li><li data-checked="false" data-type="taskItem"><label><input type="checkbox"><span></span></label><div><p></p></div></li></ul>',
    );
    expect(html).toBe(
      '<ul style="list-style-type: none"><li><p>☒ <strong>Done</strong> item</p></li><li><p>☐</p></li></ul>',
    );
  });
});
