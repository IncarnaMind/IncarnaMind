import type { messages as english } from "../../en/claim/cutSentence";

export const messages = {
  "claim.cutSentence": "删除这句",
  "claim.cutSentence.done": "已删除这句",
  "claim.cutSentence.keywords": "删除 删去 这句 无依据",
  "claim.cutSentence.moved": "未能删除：这句话不在核对时标记的位置。请重新核对。",
} satisfies Record<keyof typeof english, string>;
