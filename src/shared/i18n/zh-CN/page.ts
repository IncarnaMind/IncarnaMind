import type { messages as english } from "../en/page";

export const messages = {
  "page.count.characters": "字符数 {count}",
  "page.count.characters.one": "字符数 1",
  "page.count.selected.characters": "字符数 {selected}/{count}",
  "page.count.selected.words": "字数 {selected}/{count}",
  "page.count.words": "字数 {count}",
  "page.count.words.one": "字数 1",
  "page.countHidden.command": "写作时隐藏字数",
  "page.countShown.command": "写作时显示字数",
  "page.countShown.keywords": "字数 字符数 统计 目标 写作 页面",
} satisfies Record<keyof typeof english, string>;
