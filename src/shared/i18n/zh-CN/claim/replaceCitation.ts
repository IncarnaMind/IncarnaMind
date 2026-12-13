import type { messages as english } from "../../en/claim/replaceCitation";

export const messages = {
  "claim.replaceCitation": "替换引用",
  "claim.replaceCitation.doesntSupport": "原引用不支持这句话",
  "claim.replaceCitation.quoteNotFound": "未找到原引用的引文",
} satisfies Record<keyof typeof english, string>;
