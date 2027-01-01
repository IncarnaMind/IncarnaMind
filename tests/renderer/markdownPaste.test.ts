import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Editor, getSchema } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { Fragment, type Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { DOMParser as LinkedomParser } from "linkedom";
import { expect, test } from "vitest";
import * as Y from "yjs";
import { withItemsOnOneLine } from "../../src/core/answers/wrappedItems";
import {
  inlineMarkdownSlice,
  isMarkdown,
  MarkdownPaste,
  markdownSlice,
} from "../../src/renderer/src/editor/markdownPaste";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { TitleLine, titlePaste } from "../../src/renderer/src/editor/titleLine";

const schema = getSchema(noteExtensions());
const empty = () =>
  EditorState.create({
    doc: schema.nodeFromJSON({
      type: "doc",
      content: [{ type: "heading", attrs: { level: 1 } }],
    }),
  });

const copied = (name: string) =>
  readFileSync(join(__dirname, "../fixtures/pasted", `${name}.txt`), "utf8");

const read = (text: string): ProseMirrorNode[] => {
  const slice = markdownSlice(empty(), text);
  if (!slice) throw new Error("Not read as Markdown.");
  return [...slice.content.content];
};

const words = (blocks: readonly ProseMirrorNode[]) =>
  blocks.map((block) => `${block.type.name}: ${block.textBetween(0, block.content.size, " | ")}`);

// protects=what a chat page's Copy button gives as Markdown arrives as headings, lists, a table, a formula and code, its sources as links and their addresses not left at the end; fails_when=a line keeps its "##" or "|", a rule row stays, or an address line is left over
test("ChatGPT's Copy button: Markdown becomes the text it describes", () => {
  const blocks = read(copied("chatgpt-button-en"));
  expect(words(blocks)).toEqual([
    "heading: Harbour ferry in 2025",
    "paragraph: The harbour ferry carried 218,600 passengers in 2025, up 12% from 2024. (harbour.example) It ran on 341 days.",
    "heading: What changed",
    "bulletList: Fares: a single ticket rose to €4.20 in March. (citynews.example) | Children under 12 still travel free. | The monthly pass costs €58. | Night boats: the last boat now leaves at 23:40.",
    "table: Year | Passengers | Days run | 2024 | 195,200 | 338 | 2025 | 218,600 | 341",
    "paragraph: Growth is , so about 12%.",
    "blockMath: ",
    "codeBlock: growth = (218600 - 195200) / 195200\nprint(growth)",
    "paragraph: You can read the annual report for the full figures.",
    "horizontalRule: ",
    "paragraph: Would you like me to turn this into a one-page summary?",
  ]);
});

test("DeepSeek's Copy button, in Chinese: its own marks become [1][3]", () => {
  const blocks = words(read(copied("deepseek-button-zh")));
  expect(blocks[0]).toBe("heading: 2025年港口渡轮运营情况");
  expect(blocks[1]).toBe(
    "paragraph: 根据港务局的年报，2025年渡轮共运送乘客218,600人次，比2024年增长12%[1][3]。全年运营341天。",
  );
  expect(blocks).toContain(
    "table: 年份 | 乘客人次 | 运营天数 | 2024 | 195,200 | 338 | 2025 | 218,600 | 341",
  );
});

test.each([
  "It costs $5 to $10 a day, or US$1.2m–$1.5m.",
  "从$5到$10，约US$1.2m–$1.5m。",
  "- a single ticket rose to EUR 4.20\n- children under 12 travel free",
  "* Prices exclude VAT.",
  "#1 of 3 in the region",
  "# install\nnpm run build",
  "a | b",
  "The rate is 5 * 3 * 2.",
  "[1] Harbour Authority annual report 2025",
])("%s stays as it was typed", (text) => {
  expect(isMarkdown(text)).toBe(false);
});

test("prices in Markdown are never a formula, and what isn't read stays as its words", () => {
  const blocks = read(
    "## Fares\n\nFrom $5 to $10, or US$1.2m–$1.5m. 从$5到$10。\n\n<b>Kept</b> [no address][9]\n\n[7]: https://a.example/unused",
  );
  expect(words(blocks)).toEqual([
    "heading: Fares",
    "paragraph: From $5 to $10, or US$1.2m–$1.5m. 从$5到$10。",
    "paragraph: <b>Kept</b> [no address][9]",
    "paragraph: [7]: https://a.example/unused",
  ]);
});

// protects=a signature pasted into a new Note stays the text it is, its lines one under the other (#5028); fails_when=its lines are joined into the Note's title
test.each(["Kind regards,\nJo Lindqvist", "祝好\n林乔"])("%j is never the title", (text) => {
  const lines = text
    .split("\n")
    .flatMap((line, at) => [...(at ? [schema.node("hardBreak")] : []), schema.text(line)]);
  const pasted = titlePaste(
    empty(),
    new Slice(Fragment.from(schema.node("paragraph", null, lines)), 1, 1),
  );
  expect(pasted?.inserted).toBe(false);
});

const pasteLine = (text: string) => {
  const paragraph = schema.nodes.paragraph?.create(null, schema.text(text));
  const prepared = titlePaste(empty(), new Slice(Fragment.from(paragraph ?? []), 1, 1));
  return prepared?.inserted ? "title" : "text";
};

// protects=one pasted paragraph is text Check reads, not the Note's title, which it doesn't; fails_when=a pasted sentence becomes the title and Check stays grey
test.each([
  ["Harbour ferry in 2025", "title"],
  ["2025年港口渡轮运营情况", "title"],
  ["How many people took the ferry?", "title"],
  ["The ferry carried 218,600 passengers in 2025.", "text"],
  ["2025年渡轮共运送乘客218,600人次。", "text"],
  ["The ferry stopped running. (City News)", "text"],
  ["渡轮已停航。（海港日报）", "text"],
  ["Harbour ferry (2025)", "title"],
  ["港口渡轮（2025年）", "title"],
  ["The ferry carried 218,600 passengers. The last boat leaves at 23:40", "text"],
  [`The ferry carried 218,600 passengers in 2025 and ${"more ".repeat(20)}`, "text"],
  ["港".repeat(61), "text"],
  ["港".repeat(60), "title"],
])("%s pasted alone into a new Note is its %s", (line, read) => {
  expect(pasteLine(line)).toBe(read);
});

test("Markdown dropped in the Note isn't what Undo gives back after the next paste", () => {
  const [plugin] = MarkdownPaste.config.addProseMirrorPlugins?.call({} as never) ?? [];
  if (!plugin) throw new Error("No plugin.");
  const dropped = "## Costs\n\nRepairs cost £12,400.";
  let state = empty();
  const view = {
    get state() {
      return state;
    },
    dispatch(transaction: Transaction) {
      state = state.apply(transaction);
    },
  } as EditorView;
  const readsText = () =>
    plugin.props.clipboardTextParser?.call(plugin, dropped, state.selection.$from, false, view);
  const pastes = (text: string) =>
    plugin.props.handlePaste?.call(
      plugin,
      view,
      { clipboardData: { getData: () => text } } as unknown as ClipboardEvent,
      markdownSlice(state, dropped) ?? Slice.empty,
    );
  readsText();
  expect(pastes("The last boat leaves at 23:40.")).toBe(false);
  expect(state.doc.textContent).toBe("");
  readsText();
  expect(pastes(dropped)).toBe(true);
  expect(state.doc.textContent).toBe("CostsRepairs cost £12,400.");
});

test("a list item's words broken at a narrow width are one line, nested and in Chinese (#5028)", () => {
  expect(
    words(
      read(
        [
          "# Fares",
          "",
          "- Children under 12 still travel",
          "  free on every line,",
          "  at any hour",
          "  1. The night boat",
          "     leaves at 23:40",
          "- 十二岁以下的儿童仍可免费",
          "  乘坐所有线路",
        ].join("\n"),
      ),
    ),
  ).toEqual([
    "heading: Fares",
    "bulletList: Children under 12 still travel free on every line, at any hour | The night boat leaves at 23:40 | 十二岁以下的儿童仍可免费乘坐所有线路",
  ]);
});

test.each([
  ["the author's own break", "- Harbour Office  \n  open every day"],
  ["the author's own break, a backslash", "- Harbour Office\\\n  open every day"],
  ["a sentence that ended", "- The boat is old.\n  it carries 40"],
  ["what a colon names", "- 两位业主：\n  市政府和港务局"],
  ["a term over its description", "- **Night boat**\n  leaves at 23:40"],
  ["a setting", "- name: build\n  run: npm test"],
  ["code", "```yaml\n- one\n  two\n```"],
  ["code in an item", "- Run this:\n\n  ```\n  - one\n    two\n  ```"],
  ["a line that isn't set in", "- The night boat\nleaves at 23:40"],
])("in a pasted list, a line stays its own: %s", (_, text) => {
  expect(withItemsOnOneLine(text)).toBe(text);
});

const markedRuns = (doc: ProseMirrorNode): string[] => {
  const runs: string[] = [];
  doc.descendants((node) => {
    if (node.isText) {
      const names =
        node.marks
          .map((mark) => mark.type.name)
          .sort()
          .join("+") || "-";
      runs.push(`${names}:${node.text}`);
    }
    return true;
  });
  return runs;
};

let domReady = false;
function makeDomDocument(): Document {
  const page = new LinkedomParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  Object.defineProperty(page, "styleSheets", { value: [] });
  Object.defineProperty(page, "implementation", {
    value: { createHTMLDocument: makeDomDocument },
  });
  return page as unknown as Document;
}

class BrowserDOMParser {
  parseFromString(html: string, type: DOMParserSupportedType) {
    return new LinkedomParser().parseFromString(
      /<body\b/i.test(html) ? html : `<!doctype html><html><body>${html}</body></html>`,
      type as "text/html",
    );
  }
}

function ensureDom(): void {
  if (domReady) return;
  const dom = makeDomDocument();
  Object.assign(globalThis, {
    window: dom.defaultView,
    document: dom,
    DOMParser: BrowserDOMParser,
    MutationObserver: class {
      observe() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    getComputedStyle: () => ({
      fontStyle: "",
      fontWeight: "",
      fontSize: "",
      fontFamily: "",
      letterSpacing: "",
      textTransform: "",
      getPropertyValue: () => "",
    }),
  });
  domReady = true;
}

function pasteClipboard(editor: Editor, data: Record<string, string>): void {
  const types = Object.keys(data);
  const clipboardData = {
    types,
    files: [] as unknown as FileList,
    items: [] as unknown as DataTransferItemList,
    getData: (type: string) => data[type] ?? "",
  } as unknown as DataTransfer;
  const event = new window.Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, "clipboardData", { value: clipboardData });
  editor.view.dom.dispatchEvent(event);
}

function openInlineEditor(content: Record<string, unknown>) {
  ensureDom();
  const ydoc = new Y.Doc();
  const host = document.createElement("div");
  const editor = new Editor({
    element: host,
    editorProps: { handleScrollToSelection: () => true },
    extensions: [
      ...noteExtensions(),
      Collaboration.configure({ document: ydoc, field: "blocks" }),
      TitleLine,
      MarkdownPaste,
    ],
  });
  editor.commands.setContent(content);
  yUndoPluginKey.getState(editor.state)?.undoManager?.clear();
  return {
    editor,
    destroy: () => {
      editor.destroy();
      ydoc.destroy();
    },
  };
}

// protects=plain-text pastes format inline Markdown (**bold**, *italic*, _italic_, ~~strike~~, `code`, ==highlight==) in English and Chinese without altering surrounding words or HTML pastes; fails_when=plain text keeps raw signs, Chinese-adjacent bold is missed, or surrounding underscores/asterisks are rewritten
test.each([
  [
    "Revenue was **up 8%** on the year.",
    ["-:Before a_b_c and *x*Revenue was ", "bold:up 8%", "-: on the year. after."],
  ],
  [
    "营收**同比增长 8%**，高于预期。",
    ["-:Before a_b_c and *x*营收", "bold:同比增长 8%", "-:，高于预期。 after."],
  ],
  [
    "Run `npm test` before you push.",
    ["-:Before a_b_c and *x*Run ", "code:npm test", "-: before you push. after."],
  ],
  [
    "请先运行 `npm test` 再提交。",
    ["-:Before a_b_c and *x*请先运行 ", "code:npm test", "-: 再提交。 after."],
  ],
  [
    "The ==key point== is the date.",
    ["-:Before a_b_c and *x*The ", "highlight:key point", "-: is the date. after."],
  ],
  [
    "这是==重点内容==，请核对。",
    ["-:Before a_b_c and *x*这是", "highlight:重点内容", "-:，请核对。 after."],
  ],
  [
    "It was ~~400~~ 412 calls.",
    ["-:Before a_b_c and *x*It was ", "strike:400", "-: 412 calls. after."],
  ],
  [
    "原为~~400~~ 412 次调用。",
    ["-:Before a_b_c and *x*原为", "strike:400", "-: 412 次调用。 after."],
  ],
  [
    "One *word* here and _another_ there.",
    [
      "-:Before a_b_c and *x*One ",
      "italic:word",
      "-: here and ",
      "italic:another",
      "-: there. after.",
    ],
  ],
  [
    "包含 *斜体词* 和 _另一斜体_。",
    ["-:Before a_b_c and *x*包含 ", "italic:斜体词", "-: 和 ", "italic:另一斜体", "-:。 after."],
  ],
  [
    "First line with **bold**.\n\nSecond paragraph, `code`.",
    [
      "-:Before a_b_c and *x*First line with ",
      "bold:bold",
      "-:.",
      "-:Second paragraph, ",
      "code:code",
      "-:. after.",
    ],
  ],
])(
  "pasted plain text formats inline marks without touching surrounding text: %s",
  (text, expected) => {
    const { editor, destroy } = openInlineEditor({
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "T" }] },
        { type: "paragraph", content: [{ type: "text", text: "Before a_b_c and *x* after." }] },
      ],
    });
    try {
      const pos = editor.state.doc.content.size - 8;
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)),
      );
      pasteClipboard(editor, { "text/plain": text });
      expect(markedRuns(editor.state.doc).slice(1)).toEqual(expected);

      // One Undo returns the exact clipboard text; a second Undo restores the original Note.
      editor.commands.undo();
      const afterFirstUndo = editor.state.doc.textBetween(0, editor.state.doc.content.size, "\n");
      expect(afterFirstUndo).toContain(text.split("\n")[0] ?? "");
      editor.commands.undo();
      expect(markedRuns(editor.state.doc).slice(1)).toEqual(["-:Before a_b_c and *x* after."]);
    } finally {
      destroy();
    }
  },
);

// protects=identifiers, powers, multiplications, Python kwargs, globs, paths, formulas and spaced signs pasted as plain text stay letter for letter; fails_when=any of them receives bold, italic, code, strike or highlight marks
test.each([
  "__init__",
  "snake_case_name",
  "file_a_b.txt",
  "2**3**4",
  "5*3*2",
  "f(**kwargs, **opts)",
  "*.ts and *.js",
  "*.ts,*.js",
  "/usr/local/_tmp_/file.txt",
  "src/_internal_/index.ts",
  "C:\\Users\\_tmp_\\report.docx",
  "https://example.com/_a_/_b_?x==1&y==2",
  "$x_1 + x_2 = y$",
  "$(a)*(b) + (c)*(d)$",
  "(a+b)*(c+d) + (e+f)*(g+h)",
  "if (x==1 && y==2)",
  "a === b && c === d",
  "** bold ** and * italic * and ` code ` and ~~ strike ~~ and == hi ==",
  "带*为必填项，带*为选填项。",
  "标*者为关联交易，标*且加粗者为重大。",
  "注：*为估计值，*为审计值。",
  "注：*为估计值，**为审计值，详见附注。",
  "包含*斜体词*和_另一斜体_。",
  "姓名_张三_年龄_20_岁",
  "(*) estimated, (**) audited, (*) again",
  "约10~~20人，30~~40天",
  "A*、B*、C* 为关联方",
  "Rev*, Cost*, Margin*",
  "¥*** and ****1234",
  "Items marked * are estimates; items marked ** are audited.",
  "路径 src/_internal_/a.ts 和变量 snake_case_name、__init__ 与公式 $x_1 + x_2 = y$ 保持不变。",
])("literal signs in plain text stay letter for letter: %s", (text) => {
  expect(inlineMarkdownSlice(empty(), [[text]])).toBeNull();
});

test("HTML paste, Paste as plain text, and code blocks keep inline Markdown signs literal", () => {
  const sample = "Revenue was **up 8%** and `npm test` and ~~400~~ and ==key==.";

  // 1. HTML paste is never read as Markdown.
  const htmlCase = openInlineEditor({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "Start " }] }],
  });
  try {
    const end = htmlCase.editor.state.doc.content.size - 1;
    htmlCase.editor.view.dispatch(
      htmlCase.editor.state.tr.setSelection(TextSelection.create(htmlCase.editor.state.doc, end)),
    );
    pasteClipboard(htmlCase.editor, { "text/html": `<p>${sample}</p>`, "text/plain": sample });
    expect(markedRuns(htmlCase.editor.state.doc)).toEqual([`-:${`Start ${sample}`}`]);
  } finally {
    htmlCase.destroy();
  }

  // 2. Paste as plain text (plain = true) changes nothing.
  const [plugin] = MarkdownPaste.config.addProseMirrorPlugins?.call({} as never) ?? [];
  const state = empty();
  expect(
    plugin?.props.clipboardTextParser?.call(plugin, sample, state.selection.$from, true, {
      state,
    } as EditorView),
  ).toBeNull();

  // 3. A code block takes the text as it is.
  const codeCase = openInlineEditor({
    type: "doc",
    content: [{ type: "codeBlock", content: [{ type: "text", text: "let a = 1;\n" }] }],
  });
  try {
    const end = codeCase.editor.state.doc.content.size - 1;
    codeCase.editor.view.dispatch(
      codeCase.editor.state.tr.setSelection(TextSelection.create(codeCase.editor.state.doc, end)),
    );
    pasteClipboard(codeCase.editor, { "text/plain": sample });
    expect(markedRuns(codeCase.editor.state.doc)).toEqual([`-:${`let a = 1;\n${sample}`}`]);
  } finally {
    codeCase.destroy();
  }
});

// protects=pasting inline or block Markdown over a multi-cell CellSelection delegates to table paste without wiping sibling cells, and one Undo restores all old cells; fails_when=MarkdownPaste replaces only one cell or empties the other selected cells
test("pasting inline or block Markdown over selected table cells fills them and undoes in one step", () => {
  const tableDoc = {
    type: "doc",
    content: [
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [{ type: "paragraph", content: [{ type: "text", text: "Old A" }] }],
              },
              {
                type: "tableCell",
                content: [{ type: "paragraph", content: [{ type: "text", text: "Old B" }] }],
              },
              {
                type: "tableCell",
                content: [{ type: "paragraph", content: [{ type: "text", text: "Old C" }] }],
              },
            ],
          },
        ],
      },
    ],
  };

  const cellPositions = (doc: ProseMirrorNode): number[] => {
    const positions: number[] = [];
    doc.descendants((node, pos) => {
      if (node.type.name === "tableCell") positions.push(pos);
    });
    return positions;
  };

  const cellTexts = (doc: ProseMirrorNode): string[] => {
    const cells: string[] = [];
    doc.descendants((node) => {
      if (node.type.name === "tableCell") cells.push(node.textContent);
    });
    return cells;
  };

  // 1. Inline Markdown (**up 8%**) fills all three selected cells with bold text; one Undo restores old cells.
  const inlineCase = openInlineEditor(tableDoc);
  try {
    const cells = cellPositions(inlineCase.editor.state.doc);
    expect(cells).toHaveLength(3);
    inlineCase.editor.view.dispatch(
      inlineCase.editor.state.tr.setSelection(
        CellSelection.create(inlineCase.editor.state.doc, cells[0] as number, cells[2] as number),
      ),
    );
    pasteClipboard(inlineCase.editor, { "text/plain": "**up 8%**" });
    expect(cellTexts(inlineCase.editor.state.doc)).toEqual(["up 8%", "up 8%", "up 8%"]);
    expect(markedRuns(inlineCase.editor.state.doc)).toEqual([
      "bold:up 8%",
      "bold:up 8%",
      "bold:up 8%",
    ]);
    inlineCase.editor.commands.undo();
    expect(cellTexts(inlineCase.editor.state.doc)).toEqual(["Old A", "Old B", "Old C"]);
  } finally {
    inlineCase.destroy();
  }

  // 2. Block Markdown over the same three selected cells loses no cell without one Undo restoring all old cells.
  const blockCase = openInlineEditor(tableDoc);
  try {
    const cells = cellPositions(blockCase.editor.state.doc);
    blockCase.editor.view.dispatch(
      blockCase.editor.state.tr.setSelection(
        CellSelection.create(blockCase.editor.state.doc, cells[0] as number, cells[2] as number),
      ),
    );
    pasteClipboard(blockCase.editor, { "text/plain": "## Summary\n\n- **First**\n- Second" });
    const afterCells = cellTexts(blockCase.editor.state.doc);
    expect(afterCells.every((text) => text.includes("Summary") && text.includes("First"))).toBe(
      true,
    );
    blockCase.editor.commands.undo();
    expect(cellTexts(blockCase.editor.state.doc)).toEqual(["Old A", "Old B", "Old C"]);
  } finally {
    blockCase.destroy();
  }
});
