import type { messages as english } from "../../en/error/verify";

export const messages = {
  "error.verify.noPath": "请选择要核对的文档。",
  "error.verify.notAllRead": "Word 文件有一部分没能读入这篇笔记，暂时无法找出其中的说法。",
  "error.verify.notVerifying": "这篇笔记没有在核对文档。",
  "error.verify.request": "无法读取这个核对文档的请求。",
} satisfies Record<keyof typeof english, string>;
