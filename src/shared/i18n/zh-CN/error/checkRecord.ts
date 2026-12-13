import type { messages as english } from "../../en/error/checkRecord";

export const messages = {
  "error.checkRecord.noPdf": "这个版本的 IncarnaMind 无法生成 PDF。",
} satisfies Record<keyof typeof english, string>;
