import type { messages as english } from "../../en/error/reference";

export const messages = {
  "error.reference.notDoi": "“{text}”不是有效的 DOI。",
  "error.reference.notYear": "“{text}”不是年份或日期。",
  "error.reference.tooLong": "引用信息中的每一项不能超过 {max} 个字符。",
} satisfies Record<keyof typeof english, string>;
