import type { messages as english } from "../../en/claim/readAll";

export const messages = {
  "claim.readAll.notFound": "已通读“{scope}”，未找到相关内容。",
} satisfies Record<keyof typeof english, string>;
