import type { messages as english } from "../../en/claim/citedCaseUnchecked";

export const messages = {
  "claim.citedCaseUnchecked": "未核对：引用的判决不在你的文档中。依赖前请在你的法律数据库中查证。",
} satisfies Record<keyof typeof english, string>;
