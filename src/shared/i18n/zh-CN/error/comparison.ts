import type { messages as english } from "../../en/error/comparison";

export const messages = {
  "error.comparison.notFound": "这个对比表不在此笔记中。",
} satisfies Record<keyof typeof english, string>;
