import type { messages as english } from "../../en/export/hiddenColumns";

export const messages = {
  "export.hiddenColumns.one": "已排除 1 个隐藏列",
  "export.hiddenColumns.other": "已排除 {count} 个隐藏列",
} satisfies Record<keyof typeof english, string>;
