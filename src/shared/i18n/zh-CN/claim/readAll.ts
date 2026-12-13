import type { messages as english } from "../../en/claim/readAll";

export const messages = {
  "claim.readAll.notFound": "我已通读“{scope}”，没有找到。",
} satisfies Record<keyof typeof english, string>;
