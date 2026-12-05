import type { messages as english } from "../en/citedSource";

export const messages = {
  "citedSource.accessed": "访问于 {date}",
  "citedSource.cited": "{entry}。引用位置：{locations}",
  "citedSource.list": "；",
  "citedSource.separator": "，",
  "citedSource.title": "来源",
} satisfies Record<keyof typeof english, string>;
