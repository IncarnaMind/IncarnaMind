import type { messages as english } from "../../en/error/tag";

export const messages = {
  "error.tag.notFound": "这个标签不存在或已删除。",
} satisfies Record<keyof typeof english, string>;
