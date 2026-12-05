import type { messages as english } from "../../en/error/handedFile";

export const messages = {
  "error.handedFile.notFound": "这个文件不存在或已删除。",
} satisfies Record<keyof typeof english, string>;
