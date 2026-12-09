import type { messages as english } from "../../en/claim/checkAnyway";

export const messages = {
  "claim.checkAnyway": "仍然核对",
  "claim.checkAnyway.notFoundFallback": "已按要求对照文档核对，未找到支持依据。",
} satisfies Record<keyof typeof english, string>;
