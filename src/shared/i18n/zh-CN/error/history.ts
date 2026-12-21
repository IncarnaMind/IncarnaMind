import type { messages as english } from "../../en/error/history";

export const messages = {
  "error.history.gone": "该版本已不再保留。",
  "error.redline.noEarlierVersion": "没有保留可供比较的早期 Word 版本。",
  "error.redline.documentId": "文档 ID 不能为空。",
  "error.redline.requestId": "核对请求缺少 ID。",
  "error.redline.alreadyRunning": "该核对正在进行中。",
  "error.redline.notRedline": "此笔记不是 Word 版本对比。",
  "error.versions.unknownTarget": "无法打开该项目的版本列表。",
  "error.versions.unknownVersion": "未找到该版本。",
  "error.versions.noCompare": "该项目不支持逐词对比。",
  "error.versions.cannotPutBack": "该版本无法恢复。",
  "error.versions.cannotRename": "只有笔记版本可以命名。",
} satisfies Record<keyof typeof english, string>;
