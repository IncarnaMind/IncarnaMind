import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getSchema } from "@tiptap/core";
import {
  DOMSerializer,
  Fragment,
  DOMParser as ProseMirrorDOMParser,
  type Node as ProseMirrorNode,
} from "@tiptap/pm/model";
import { DOMParser, parseHTML } from "linkedom";
import { beforeEach, expect, test, vi } from "vitest";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { fromPage } from "../../src/renderer/src/editor/pagePaste";
import { fromWord } from "../../src/renderer/src/editor/wordPaste";

beforeEach(() => {
  // linkedom leaves a fragment outside the body, where a browser puts it in one.
  class BrowserParser {
    parseFromString(html: string, type: "text/html") {
      return new DOMParser().parseFromString(
        /<body\b/i.test(html) ? html : `<!doctype html><html><body>${html}</body></html>`,
        type,
      );
    }
  }
  vi.stubGlobal("DOMParser", BrowserParser);
});

const copied = (name: string) =>
  readFileSync(join(__dirname, "../fixtures/pasted", `${name}.html`), "utf8");

function pasted(html: string): ProseMirrorNode {
  const read = fromPage(fromWord(html));
  const { document } = parseHTML(`<!doctype html><html><body>${read}</body></html>`);
  return ProseMirrorDOMParser.fromSchema(getSchema(noteExtensions())).parse(
    document.body as unknown as Node,
  );
}

const typed = (doc: ProseMirrorNode, type: string) => {
  const found: ProseMirrorNode[] = [];
  doc.descendants((node) => {
    if (node.type.name === type) found.push(node);
  });
  return found;
};

const links = (doc: ProseMirrorNode) => {
  const found: { text: string; href: string; class: unknown }[] = [];
  doc.descendants((node) => {
    const link = node.marks.find((mark) => mark.type.name === "link");
    if (link)
      found.push({ text: node.text ?? "", href: link.attrs.href, class: link.attrs.class || null });
  });
  return found;
};

// protects=an answer selected on a chat page keeps one formula, its code as code and its sources as links set apart, with none of the page's own style names or buttons; fails_when=a formula pastes twice, "Copy code" becomes a sentence, or a source's name runs into the next sentence
test("an answer selected on ChatGPT's page pastes once and whole", () => {
  const doc = pasted(copied("chatgpt-selection-en"));
  expect(typed(doc, "inlineMath").map((node) => node.attrs.latex)).toEqual([
    "g = \\frac{218600 - 195200}{195200}",
  ]);
  expect(typed(doc, "blockMath").map((node) => node.attrs.latex)).toEqual(["g \\approx 0.1199"]);
  expect(typed(doc, "codeBlock").map((node) => node.textContent.trim())).toEqual([
    "growth = (218600 - 195200) / 195200\nprint(growth)",
  ]);
  expect(typed(doc, "codeBlock")[0]?.attrs.language).toBe("python");
  expect(doc.textContent).not.toContain("Copy code");
  const paragraphs = typed(doc, "paragraph").map((node) => node.textContent.trim());
  expect(paragraphs).toContain(
    "The harbour ferry carried 218,600 passengers in 2025, up 12% from 2024. (Harbour Authority) It ran on 341 days.",
  );
  expect(paragraphs).toContain("Growth is , so about 12%.");
  expect(typed(doc, "table")).toHaveLength(1);
  expect(links(doc).map((link) => link.text)).toEqual([
    "Harbour Authority",
    "City News",
    "annual report",
  ]);
  expect(links(doc).every((link) => link.class === null)).toBe(true);
});

// protects=a source number after a figure stays apart from it: 12%[1][3], each still its link; fails_when=the figure reads 12%13
test("a source number joined to a figure becomes a mark in brackets", () => {
  const doc = pasted(copied("deepseek-selection-zh"));
  expect(doc.textContent).toContain("比2024年增长12%[1][3]。全年运营341天。");
  expect(links(doc).map((link) => link.href)).toEqual([
    "https://harbour.example/zh/2025",
    "https://citynews.example/zh",
  ]);
  expect(pasted(copied("claude-selection-zh")).textContent).toContain("增长 12%。(Harbour)");
  expect(pasted(copied("perplexity-selection-en")).textContent).toContain(
    "passengers in 2025.[1][2] The last boat leaves at 23:40.[2]",
  );
});

test.each([
  ["<p>It covers 10<sup>2</sup> km, 45 m<sup>2</sup>.</p>", "It covers 10² km, 45 m²."],
  ["<p>Up 12%<sup>1</sup> on the year.</p>", "Up 12%¹ on the year."],
  ['<p>Up 12%<sup><a href="https://a.example/r#fn1">1</a></sup>.</p>', "Up 12%¹."],
  ["<p>CO<sub>2</sub> on the 21<sup>st</sup>.</p>", "CO₂ on the 21st."],
  ['<p>See chapter <a href="https://a.example/3">3</a>.</p>', "See chapter 3."],
  [
    '<p>The <a href="https://a.example/r">annual report</a> says so.</p>',
    "The annual report says so.",
  ],
  ['<p>Up 12%<a href="https://a.example/r">[1]</a>.</p>', "Up 12%[1]."],
])("%s reads as %s", (html, words) => {
  expect(pasted(html).textContent).toBe(words);
});

// protects=a list from Chinese Word or WPS, whose bullets are the letter "l" in Wingdings, stays a list; fails_when=each line starts with an "l"
test("a list copied from WPS keeps its bullets", () => {
  const doc = pasted(copied("wps-zh"));
  expect(typed(doc, "bulletList")).toHaveLength(1);
  expect(typed(doc, "listItem").map((item) => item.textContent)).toEqual([
    "末班船23:40发船。",
    "单程票4.20欧元。",
  ]);
});

test("part of a table, which comes without its table, is left as it is", () => {
  const cells =
    '<meta charset="utf-8"><tr><td><a class="x" href="https://a.example">1</a></td></tr>';
  expect(fromPage(cells)).toBe(cells);
});

// protects=a mail's quote says it is one, in a mail copied from Apple Mail and NetEase's page, and a quote the writer made in Gmail doesn't (#5028); fails_when=the mail answered is checked as the User's words, or the User's own quote isn't checked
test.each([
  ["apple-mail-reply-en", "Hi Jo,"],
  ["netease-reply-zh", "请问2025年渡轮的乘客有多少？"],
  ["gmail-draft-en", "Hi Jo,"],
])("%s: the mail answered is a mail's quote", (name, first) => {
  const [quote, ...more] = typed(pasted(copied(name)), "blockquote");
  expect(more).toEqual([]);
  expect(quote?.attrs.mail).toBe(true);
  expect(quote?.firstChild?.textContent.trim()).toBe(first);
  const { document } = parseHTML("<!doctype html><html><body></body></html>");
  const html = DOMSerializer.fromSchema(getSchema(noteExtensions())).serializeFragment(
    Fragment.from(quote ?? []),
    { document: document as unknown as Document },
  );
  document.body.append(html as unknown as Parameters<typeof document.body.append>[0]);
  expect(typed(pasted(document.body.innerHTML), "blockquote")[0]?.attrs.mail).toBe(true);
});

test("a quote made with Gmail's own button is the User's", () => {
  const own =
    '<div>As the report says:</div><blockquote class="gmail_quote" style="margin:0px 0px 0px 40px">218,600 people.</blockquote>';
  expect(typed(pasted(own), "blockquote")[0]?.attrs.mail).toBeNull();
});

test("invisible elements and 1x1 tracking pixels are dropped on paste while visible text stays", () => {
  const html =
    '<div><p>Visible line</p><span style="display:none">Hidden1</span><div hidden>Hidden2</div>' +
    '<span style="visibility:hidden">Hidden3</span><template><p>Hidden4</p></template>' +
    "<noscript>Hidden5</noscript>" +
    '<img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" width="1" height="1">' +
    "</div>";
  const doc = pasted(html);
  expect(doc.textContent).toBe("Visible line");
  expect(typed(doc, "image")).toHaveLength(0);
  expect(typed(doc, "picture")).toHaveLength(0);
});

test("effective CSS precedence and visible descendants are preserved on paste", () => {
  const html =
    '<div><p style="display:none;display:block">Overridden</p>' +
    '<p style="--display:none">CustomProp</p>' +
    '<div style="visibility:hidden">HiddenParent<span style="visibility:visible">VisibleChild</span>' +
    '<div style="display:none"><span style="visibility:visible">StillHiddenDisplay</span></div>' +
    '<div hidden><span style="visibility:visible">StillHiddenAttr</span></div></div>' +
    '<img src="data:image/png;base64,AA" width="1" height="100" style="width:400px;height:300px">' +
    '<img src="data:image/png;base64,BB" width="1%" height="100">' +
    "</div>";
  const doc = pasted(html);
  expect(doc.textContent).toContain("Overridden");
  expect(doc.textContent).toContain("CustomProp");
  expect(doc.textContent).toContain("VisibleChild");
  expect(doc.textContent).not.toContain("HiddenParent");
  expect(doc.textContent).not.toContain("StillHiddenDisplay");
  expect(doc.textContent).not.toContain("StillHiddenAttr");
  expect(typed(doc, "image")).toHaveLength(2);
});
