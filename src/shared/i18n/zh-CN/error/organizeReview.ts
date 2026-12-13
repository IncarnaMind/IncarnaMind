import type { messages as english } from "../../en/error/organizeReview";

export const messages = {
  "error.organizeReview.invalid": "无法识别对建议的这次更改。重新打开后再试一次。",
  "error.organizeReview.mergeIntoItself": "文件夹不能合并到自身。",
} satisfies Record<keyof typeof english, string>;
