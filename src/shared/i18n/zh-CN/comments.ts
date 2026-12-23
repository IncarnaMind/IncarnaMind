import type { messages as english } from "../en/comments";

export const messages = {
  "comments.add": "批注",
  "comments.address": "用 AI 处理",
  "comments.assistant.instruction":
    "请修改这条批注所在的文字，回应这条批注。只能使用这段文字及其引用（Citations）中的内容；其中没有的数字不要添加。批注：“{comment}”。原文：“{quote}”。只改这段文字，并保留其中的引用（Citations）。",
  "comments.assistant.replied": "已在正文中回应。",
  "comments.assistant.working": "正在用 AI 处理…",
  "comments.cancel": "取消",
  "comments.card": "批注",
  "comments.comment": "批注",
  "comments.delete": "删除",
  "comments.earlier": "{count} 条批注来自之前的核对",
  "comments.earlier.hide": "隐藏",
  "comments.earlier.one": "1 条批注来自之前的核对",
  "comments.earlier.show": "显示",
  "comments.edit": "编辑",
  "comments.fold": "批注（{count}）",
  "comments.keywords": "批注 注释 comment comments",
  "comments.list": "批注",
  "comments.me": "我",
  "comments.more": "更多",
  "comments.reopen": "重新打开",
  "comments.reply": "回复",
  "comments.replyPlaceholder": "回复…",
  "comments.resolve": "解决",
  "comments.resolved": "已解决",
  "comments.save": "保存",
  // Comments on selected text (#328).
  "comments.someone": "某人",
  "comments.textRemoved": "原文已删除",
} satisfies Record<keyof typeof english, string>;
