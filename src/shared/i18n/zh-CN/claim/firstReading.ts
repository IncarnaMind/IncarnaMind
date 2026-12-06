import type { messages as english } from "../../en/claim/firstReading";

export const messages = {
  "claim.firstReading.checking": "由 {decision} 初步判断，{model} 正在核对。",
  "claim.firstReading.unconfirmed": "由 {decision} 初步判断，未确认：{reason}",
} satisfies Record<keyof typeof english, string>;
