import type { messages as english } from "../../en/claim/checkAgain";

export const messages = {
  "claim.checkAgain": "重新核对",
  "claim.checkAgain.count": "重新核对 {count} 句",
  "claim.checkAgain.count.one": "重新核对 1 句",
} satisfies Record<keyof typeof english, string>;
