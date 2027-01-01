import type { Editor, Range } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import type { ReactNode } from "react";
import type { MessageKey } from "../../../shared/i18n";
import { ImageLineIcon, TableLineIcon } from "../components/icons";
import { matchName, queryWords } from "../matcher";
import { showBibliography } from "./bibliographyCommands";
import { rangeLossesAs } from "./blockKindLoss";
import { openDocumentPicker } from "./documentPicker";
import { focusNow, insertFootnote } from "./footnoteSchema";
import { insertBlock } from "./insertBlock";
import { notifyCodeBlockTextOnly } from "./lazyCodeBlock";
import { openNewMath } from "./mathVisit";
import { insertEmptyTable } from "./tableCommands";

/**
 * One entry of the slash menu. To add one, add it to `noteSlashItems`, or
 * give `SlashMenu.configure({ items })` a list that includes it (as the
 * editor does with `skillSlashItems`).
 */
export interface SlashItem {
  /** A stable name. Tests find the item by it (`slash-item-<id>`), and typing it after the slash finds the item. */
  id: string;
  /** What the menu shows: a dictionary key, or text shown as it is (e.g. a Skill's name). */
  label: MessageKey | { text: string };
  /** Shown when the item is pointed at, e.g. what a Skill is for. */
  hint?: string;
  section?: MessageKey;
  /** More words that find the item when typed after the slash, whatever the interface language. */
  keywords?: readonly string[];
  /** A small glyph before the label. */
  icon: ReactNode;
  /** Replaces the typed slash and query (`range`) with what the item inserts. */
  run(editor: Editor, range: Range): void;
}

const turnInto =
  (type: string, attrs?: Record<string, unknown>) =>
  (editor: Editor, range: Range): void => {
    editor.chain().deleteRange(range).setNode(type, attrs).run();
    focusNow(editor);
  };

/** The slash menu's entries for writing Notes. */
export const noteSlashItems: readonly SlashItem[] = [
  {
    id: "text",
    label: "editor.slash.text",
    keywords: ["paragraph", "plain"],
    icon: "T",
    run: turnInto("paragraph"),
  },
  {
    id: "heading-1",
    label: "editor.slash.heading1",
    keywords: ["h1", "title"],
    icon: "H1",
    run: turnInto("heading", { level: 1 }),
  },
  {
    id: "heading-2",
    label: "editor.slash.heading2",
    keywords: ["h2", "subtitle"],
    icon: "H2",
    run: turnInto("heading", { level: 2 }),
  },
  {
    id: "heading-3",
    label: "editor.slash.heading3",
    keywords: ["h3"],
    icon: "H3",
    run: turnInto("heading", { level: 3 }),
  },
  {
    id: "bulleted-list",
    label: "editor.slash.bulletList",
    keywords: ["bullet", "ul", "unordered", "list"],
    icon: "•",
    run: (editor, range) => {
      editor.chain().deleteRange(range).toggleBulletList().run();
      focusNow(editor);
    },
  },
  {
    id: "numbered-list",
    label: "editor.slash.numberedList",
    keywords: ["number", "ol", "ordered", "list"],
    icon: "1.",
    run: (editor, range) => {
      editor.chain().deleteRange(range).toggleOrderedList().run();
      focusNow(editor);
    },
  },
  {
    id: "checklist",
    label: "editor.slash.checklist",
    keywords: ["todo", "task", "checkbox", "check"],
    icon: "☑",
    run: (editor, range) => {
      editor.chain().deleteRange(range).toggleTaskList().run();
      focusNow(editor);
    },
  },
  {
    id: "quote",
    label: "editor.slash.quote",
    keywords: ["blockquote", "citation"],
    icon: "❝",
    run: (editor, range) => {
      editor.chain().deleteRange(range).toggleBlockquote().run();
      focusNow(editor);
    },
  },
  {
    id: "picture",
    label: "editor.slash.picture",
    // "tupian" is 图片 in pinyin; "image" and "photo" are what it is called elsewhere.
    keywords: ["image", "photo", "picture", "screenshot", "tupian"],
    icon: <ImageLineIcon />,
    run(editor, range) {
      editor.commands.deleteRange(range);
      editor.commands.choosePicture();
    },
  },
  {
    id: "divider",
    label: "editor.slash.divider",
    keywords: ["rule", "line", "hr", "separator"],
    icon: "—",
    run(editor, range) {
      const pos = insertBlock(editor, range, { type: "horizontalRule" });
      // The cursor goes on to the line after it.
      if (pos !== null) {
        editor
          .chain()
          .setTextSelection(TextSelection.near(editor.state.doc.resolve(pos + 1), 1).from)
          .scrollIntoView()
          .run();
        focusNow(editor);
      }
    },
  },
  {
    id: "table",
    label: "editor.slash.table",
    keywords: ["grid", "columns", "rows"],
    icon: <TableLineIcon />,
    run(editor, range) {
      if (editor.storage.tableKeys?.openGridPicker) {
        editor.commands.deleteRange(range);
        editor.storage.tableKeys.openGridPicker();
        return;
      }
      insertEmptyTable(editor, 3, 3, range);
    },
  },
  {
    id: "contents",
    label: "editor.slash.contents",
    keywords: ["toc", "outline", "contents", "mulu", "目录"],
    icon: "☰",
    run(editor, range) {
      const pos = insertBlock(editor, range, { type: "tableOfContents" });
      if (pos !== null) {
        editor
          .chain()
          .setTextSelection(TextSelection.near(editor.state.doc.resolve(pos + 1), 1).from)
          .scrollIntoView()
          .run();
        focusNow(editor);
      }
    },
  },
  {
    id: "code",
    label: "editor.slash.codeBlock",
    keywords: ["code", "codeblock", "pre"],
    icon: "{ }",
    run(editor, range) {
      const codeBlock = editor.schema.nodes.codeBlock;
      if (
        codeBlock &&
        rangeLossesAs(
          editor.state.tr.delete(range.from, range.to).doc,
          range.from,
          range.from,
          codeBlock,
        ).length > 0
      ) {
        editor.chain().deleteRange(range).run();
        focusNow(editor);
        notifyCodeBlockTextOnly();
        return;
      }
      editor.chain().deleteRange(range).setNode("codeBlock").run();
      focusNow(editor);
    },
  },
  {
    id: "math",
    label: "editor.slash.math",
    keywords: ["math", "equation", "formula", "latex", "katex", "tex"],
    icon: "∑",
    run(editor, range) {
      openNewMath(editor, () =>
        insertBlock(editor, range, { type: "blockMath", attrs: { latex: "" } }),
      );
    },
  },
  {
    id: "inline-math",
    label: "editor.slash.inlineMath",
    keywords: ["math", "equation", "formula", "latex", "katex", "tex", "inline"],
    icon: "x²",
    run(editor, range) {
      openNewMath(editor, () => {
        editor
          .chain()
          .deleteRange(range)
          .insertContent({ type: "inlineMath", attrs: { latex: "" } })
          .run();
        return range.from;
      });
    },
  },
  {
    id: "footnote",
    label: "editor.slash.footnote",
    // "jiaozhu" is 脚注 in pinyin.
    keywords: ["note", "endnote", "jiaozhu"],
    icon: "¹",
    run(editor, range) {
      // No focus command: its focus comes a frame later, and would take it from the footnote's text.
      editor.commands.deleteRange(range);
      insertFootnote(editor);
    },
  },
  {
    id: "bibliography",
    label: "editor.slash.bibliography",
    keywords: ["sources", "references", "citations", "cankao", "wenxian"],
    icon: "§",
    run(editor, range) {
      editor.commands.deleteRange(range);
      focusNow(editor);
      showBibliography(editor);
    },
  },
];

/**
 * The two things writing a Note does with its Documents (#281), first in its
 * "/" menu: Cite… opens a search for the sentence being written and puts a
 * checked Citation where the "/" was; Link a Document types the "@" that
 * opens the picker of Documents, in a Note, where the "/" was.
 */
export function citeWhileWritingItems(
  citeHint: string,
  onCite: (editor: Editor, range: Range) => void,
): readonly SlashItem[] {
  return [
    {
      id: "cite",
      label: "editor.slash.cite",
      hint: citeHint,
      // "citation", "reference" and "source" stay the Quote block's and the Bibliography's,
      // which they find, as before #281.
      keywords: ["passage", "yinyong", "引用"],
      icon: "[1]",
      run: (editor, range) => onCite(editor, range),
    },
    {
      id: "link-document",
      label: "editor.slash.linkDocument",
      keywords: ["link", "file", "mention", "lianjie", "wendang", "文档"],
      icon: "@",
      run(editor, range) {
        editor.commands.deleteRange(range);
        openDocumentPicker(editor, range.from);
      },
    },
  ];
}

/**
 * The items `query` finds, in their order: those with a word of their label,
 * ID or keywords starting with it, as a Chinese label is found by its pinyin
 * ("biaoge" for 表格) or initials ("bg") through the one matcher ⌘K uses.
 */
export function matchSlashItems(
  items: readonly SlashItem[],
  query: string,
  labelOf: (item: SlashItem) => string,
): SlashItem[] {
  const words = queryWords(query);
  if (words.length === 0) return [...items];
  return items.filter((item) => {
    const text = [labelOf(item), item.id, ...(item.keywords ?? [])].join(" ");
    return matchName(words, text)?.atWordStart === true;
  });
}
