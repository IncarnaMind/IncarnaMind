import type { messages as english } from "../../en/export/clean";

export const messages = {
  "export.clean": "清稿",
  "export.clean.detail": "不含批注、修订和 AI 标记",
  "export.clean.keywords": "清稿 终稿 干净 无批注 无修订",
  "export.clean.menu": "Word 清稿",
  "export.clean.more": "{first}等 {total} 人",
  "export.clean.suggested": "有 {count} 处建议的修订未包含",
  "export.clean.suggested.one": "有 1 处建议的修订未包含",
  "export.clean.tracked": "{person}的 {count} 处修改仍显示为修订",
  "export.clean.tracked.one": "{person}的 1 处修改仍显示为修订",
  "export.clean.tracked.unnamed": "文件中有 {count} 处修改仍显示为修订",
  "export.clean.tracked.unnamed.one": "文件中有 1 处修改仍显示为修订",
  "export.clean.two": "{first}和{second}",
} satisfies Record<keyof typeof english, string>;
