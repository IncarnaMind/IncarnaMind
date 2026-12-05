import type { messages as english } from "../../en/claim/readSome";

export const messages = {
  "claim.readSome.notFound": "已读取“{scope}”的 {pages} 页，共 {of} 页，没有找到。",
  "claim.readSome.notFound.one": "已读取“{scope}”的 {pages} 页，共 1 页，没有找到。",
} satisfies Record<keyof typeof english, string>;
