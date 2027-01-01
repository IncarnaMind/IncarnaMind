import type { messages as english } from "../../en/claim/fixing";

export const messages = {
  "claim.fixing": "{agent} 正在修改这句话…",
  "claim.fixing.sentence": "{agent} 正在修改“{snippet}”…",
} satisfies Record<keyof typeof english, string>;
