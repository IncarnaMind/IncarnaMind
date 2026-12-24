import type { messages as english } from "../en/steps";

export const messages = {
  "steps.check.checkTheRest": "核对其余",
  "steps.check.checkTheRest.cancel": "取消",
  "steps.check.checkTheRest.go": "核对",
  "steps.live.readDocument.around": "正在读取“{document}”中 {passage} 前后的内容…",
  "steps.live.readDocument.opening": "正在读取“{document}”的开头…",
  "steps.live.readDocument.pages": "正在读取“{document}”第 {pages} 页…",
  "steps.readDocument.around": "读取了“{document}”中 {passage} 前后的内容",
  "steps.readDocument.none": "未读取到“{document}”的内容",
  "steps.readDocument.opening": "读取了“{document}”的开头",
  "steps.readDocument.pages": "读取了“{document}”第 {pages} 页",
  "steps.scope.more": "{scope}等 {total} 项",
} satisfies Record<keyof typeof english, string>;
