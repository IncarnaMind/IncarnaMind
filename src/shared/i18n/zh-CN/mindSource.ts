import type { messages as english } from "../en/mindSource";

export const messages = {
  "mindSource.fileLine": "你的笔记快照，{date} {time}。",
  "mindSource.unique": "快照 {code}",
} satisfies Record<keyof typeof english, string>;
