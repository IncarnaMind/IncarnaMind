import type { messages as english } from "../en/mindCheck";

export const messages = {
  "mindCheck.alreadyChecking": "正在核对这篇笔记",
  "mindCheck.ask.claims.all": "要对照你的文档，核对这篇笔记中的 {count} 句吗？",
  "mindCheck.ask.claims.all.one": "要对照你的文档，核对这篇笔记中的 1 句吗？",
  "mindCheck.ask.claims.folder": "要对照这个文件夹中的文档，核对这篇笔记中的 {count} 句吗？",
  "mindCheck.ask.claims.folder.one": "要对照这个文件夹中的文档，核对这篇笔记中的 1 句吗？",
  "mindCheck.ask.unestimated": "无法估算费用",
  "mindCheck.cancel": "暂不",
  "mindCheck.changed.none": "没有改动",
  "mindCheck.check": "核对",
  "mindCheck.closed": "核对未开始：笔记里的提问已关闭。",
  "mindCheck.command": "核对",
  "mindCheck.command.keywords": "核对 全部 整篇 草稿 发送前 说法 句子 引用 数字 矛盾 笔记",
  "mindCheck.command.purpose": "对照文档核对这篇笔记的引用、句子和数字，以及文件夹中的矛盾",
  "mindCheck.declined": "核对未开始：你在笔记里选择了“暂不”。",
  "mindCheck.every": "重新核对每一句",
  "mindCheck.nothingToCheck": "没有需要核对的内容",
  "mindCheck.waitingForOk": "在笔记里确认后，核对才会开始。",
} satisfies Record<keyof typeof english, string>;
