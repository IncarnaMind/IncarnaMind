import type { messages as english } from "../../en/claim/ownSource";

export const messages = {
  "claim.ownSource": "你自己的记录，不是外部来源",
} satisfies Record<keyof typeof english, string>;
