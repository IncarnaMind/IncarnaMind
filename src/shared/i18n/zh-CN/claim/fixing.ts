import type { messages as english } from "../../en/claim/fixing";

export const messages = {
  "claim.fixing": "{agent} 正在修改这句话…",
} satisfies Record<keyof typeof english, string>;
