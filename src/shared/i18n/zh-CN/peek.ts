import type { messages as english } from "../en/peek";

export const messages = {
  "peek.addTags": "+ 添加标签",
  "peek.ask": "就此文档提问",
  "peek.kind": "类型",
  "peek.label": "预览：{name}",
} satisfies Record<keyof typeof english, string>;
