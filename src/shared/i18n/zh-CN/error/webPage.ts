import type { messages as english } from "../../en/error/webPage";

export const messages = {
  "error.webPage.keepLookNotBoolean": "是否保留网页原貌只能是 true 或 false。",
  "error.webPage.localModeOnceNotBoolean": "是否放行这一个网页只能是 true 或 false。",
  "error.webPage.lookGone": "这个网页原貌的 PDF 已不存在。",
  "error.webPage.lookNotWebPage": "只有网页才能保留原貌。",
} satisfies Record<keyof typeof english, string>;
