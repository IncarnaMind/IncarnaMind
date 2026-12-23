import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getSchema } from "@tiptap/core";
import { Fragment, type Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { expect, test } from "vitest";
import { withItemsOnOneLine } from "../../src/core/answers/wrappedItems";
import {
  isMarkdown,
  MarkdownPaste,
  markdownSlice,
} from "../../src/renderer/src/editor/markdownPaste";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { titlePaste } from "../../src/renderer/src/editor/titleLine";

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
