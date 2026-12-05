import type { messages as english } from "../en/change";

export const messages = {
  "change.hideOriginal": "隐藏原文",
  "change.rewrote": "重写了“{heading}”",
  "change.showOriginal": "显示原文",
  "change.was": "原文：{text}",
} satisfies Record<keyof typeof english, string>;
