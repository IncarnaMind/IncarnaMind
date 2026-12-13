import type { messages as english } from "../../en/error/sources";

export const messages = {
  "error.sources.keyLooksWrong": "这看起来不像密钥。检查后重新粘贴。",
  "error.sources.nothingToFind": "先输入要搜索的内容。",
  "error.sources.yearsOrder": "起始年份晚于结束年份。",
} satisfies Record<keyof typeof english, string>;
