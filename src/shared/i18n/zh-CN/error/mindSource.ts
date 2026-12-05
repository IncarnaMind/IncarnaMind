import type { messages as english } from "../../en/error/mindSource";

export const messages = {
  "error.mindSource.none": "这篇笔记还没有作为来源的快照。",
  "error.mindSource.notSnapshot": "这个文档不是笔记的快照。",
  "error.mindSource.restore": "无法恢复快照。",
} satisfies Record<keyof typeof english, string>;
