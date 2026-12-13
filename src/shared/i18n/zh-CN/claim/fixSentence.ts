import type { messages as english } from "../../en/claim/fixSentence";

export const messages = {
  "claim.fixSentence": "修改这句话",
  "claim.fixSentence.command": "按文档修改这句话",
} satisfies Record<keyof typeof english, string>;
