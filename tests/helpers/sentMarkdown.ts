/** A Note's words and shapes as a person writes them, and what is left of them in its Markdown file. */
import type { JSONContent } from "@tiptap/core";
import { markdownToBlocks } from "../../src/core/answers/markdown";
import type { Random } from "./sentWords";

const text = (words: string, marks: JSONContent["marks"] = []): JSONContent => ({
  type: "text",
  text: words,
  ...(marks.length > 0 && { marks }),
});

const PIECES = [
  "The north quay came to 41,484",
  "港口收入核定为98,141万元",
  "（第二年）",
  "“重点”",
  "：",
  "，",
  "。",
  "*",
  "**bold**",
  "__init__",
  "snake_case_name",
  "`code`",
  "``",
  "[1]",
  "[^1]",
  "[a](b)",
  "![x](y)",
  "<b>",
  "<!-- x -->",
  "<br>",
  "R&D",
  "&amp;",
  "&copy;",
  "1. ",
  "2026.",
  "3) ",
  "- ",
  "+ ",
  "# ",
  "#",
  "C#",
  "> ",
  "a | b",
  "|",
  "---",
  "===",
  "$5 to $6",
  "$x$",
  "==",
  "=",
  "{--cut--}",
  "{++",
  "~~no~~",
  "~",
  "\\",
  "\\*",
  "https://a.example/b_c_d?x=1&y=2",
  "a@b.example",
  "\u{1F4C8}",
  "\t",
  "  ",
  " ",
  "'quoted'",
  "[ ] ",
  "[x] ",
  "!",
  "^2",
];

/** Words with a look of their own stand apart: Markdown can't make "a*（b）*c" italic. */
const LOOKED = [
  "came to 41,484",
  "核定为98,141万元",
  "a | b",
  "R&D",
  "{--cut--}s",
  "x [1] y",
  "a_b*c",
];
const MARKS = ["bold", "italic", "strike", "code"] as const;

export function markdownNote({ next, pick }: Random): JSONContent[] {
  const marks = (): JSONContent["marks"] => {
    if (next() < 0.6) return [];
    if (next() < 0.2)
      return [
        {
          type: "link",
          attrs: { href: pick(["https://a.example/b_(c)", "https://a.example/x?y=1&z=2"]) },
        },
      ];
    const one = pick(MARKS);
    const other = next() < 0.3 ? pick(["bold", "italic"] as const) : one;
    if (one === "code" || other === one) return [{ type: one }];
    return [{ type: one }, { type: other }];
  };
  const line = (breaks = true): JSONContent[] =>
    Array.from({ length: 1 + Math.floor(next() * 4) }, (): JSONContent[] => {
      if (breaks && next() < 0.08) return [{ type: "hardBreak" }];
      const looks = marks();
      if (looks?.length) return [text(" "), text(pick(LOOKED), looks), text(" ")];
      const words = Array.from({ length: 1 + Math.floor(next() * 3) }, () => pick(PIECES));
      return [text(words.join(pick(["", "", " "])))];
    })
      .flat()
      .concat(text("end"));
  const paragraph = (): JSONContent => ({ type: "paragraph", content: line() });
  const list = (depth: number): JSONContent => {
    const ordered = next() < 0.5;
    return {
      type: ordered ? "orderedList" : "bulletList",
      ...(ordered && { attrs: { start: pick([1, 1, 4]) } }),
      content: Array.from({ length: 1 + Math.floor(next() * 3) }, () => ({
        type: "listItem",
        content: [
          paragraph(),
          ...(next() < 0.15 ? [paragraph()] : []),
          ...(depth < 2 && next() < 0.3 ? [list(depth + 1)] : []),
        ],
      })),
    };
  };
  const table = (): JSONContent => {
    const columns = 1 + Math.floor(next() * 3);
    return {
      type: "table",
      content: Array.from({ length: 1 + Math.floor(next() * 3) }, (_, row) => ({
        type: "tableRow",
        content: Array.from({ length: columns }, () => ({
          type: row === 0 ? "tableHeader" : "tableCell",
          content: [paragraph()],
        })),
      })),
    };
  };
  const block = (): JSONContent => {
    switch (
      pick([
        "paragraph",
        "paragraph",
        "paragraph",
        "heading",
        "list",
        "list",
        "table",
        "quote",
        "code",
        "rule",
      ])
    ) {
      case "heading":
        return { type: "heading", attrs: { level: pick([1, 2, 3]) }, content: line(false) };
      case "list":
        return list(0);
      case "table":
        return table();
      case "quote":
        return { type: "blockquote", content: [paragraph(), ...(next() < 0.4 ? [list(1)] : [])] };
      case "code":
        return {
          type: "codeBlock",
          attrs: { language: pick([null, "sql"]) },
          content: [text(`${pick(PIECES)}\n${pick(PIECES)}\n  ${pick(PIECES)}`)],
        };
      case "rule":
        return { type: "horizontalRule" };
      default:
        return paragraph();
    }
  };
  return Array.from({ length: 1 + Math.floor(next() * 5) }, block);
}

/** The Blocks as a reader sees them, a line each: their shape, their words and how these look. */
export function seen(blocks: readonly JSONContent[]): string[] {
  const inline = (content: readonly JSONContent[] = []) => {
    const letters: string[] = [];
    let last = "";
    let run = "";
    const flush = () => {
      // Markdown has one space for several, and none at a line's ends.
      if (run) letters.push(last ? `<${last}|${run}>` : run);
      run = "";
    };
    for (const each of content) {
      if (each.type !== "text") {
        flush();
        last = "";
        letters.push(
          each.type === "hardBreak" ? "⏎" : `(${each.type} ${JSON.stringify(each.attrs)})`,
        );
        continue;
      }
      for (const letter of each.text ?? "") {
        const look = /\s/.test(letter)
          ? last
          : (each.marks ?? [])
              .map(({ type, attrs }) =>
                type === "link" ? `link ${decodeURIComponent(attrs?.href)}` : type,
              )
              .sort()
              .join();
        if (look !== last) flush();
        last = look;
        run += letter;
      }
    }
    flush();
    return letters
      .join("")
      .replace(/^(?:\s|⏎)+|(?:\s|⏎)+(?=>?$)/g, "")
      .replace(/\s+/g, " ")
      .replace(/ (?=>|⏎)|(?<=⏎) /g, "");
  };
  const lines: string[] = [];
  const visit = (node: JSONContent, around: string) => {
    if (node.type === "paragraph" || node.type === "heading" || node.type === "codeBlock") {
      const level = node.attrs?.level ?? "";
      lines.push(`${around}${node.type}${level}: ${inline(node.content)}`);
    } else if (!node.content) lines.push(`${around}${node.type}`);
    else {
      const start = node.type === "orderedList" ? (node.attrs?.start ?? 1) : "";
      lines.push(`${around}${node.type}${start}`);
      for (const each of node.content) visit(each, `${around}  `);
    }
  };
  for (const each of blocks) visit(each, "");
  return lines;
}

export const readMarkdown = (markdown: string) => markdownToBlocks(markdown) as JSONContent[];
