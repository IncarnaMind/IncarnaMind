import type { messages as english } from "../../en/export/sentNotKept";

export const messages = {
  "export.sentNotKept": "历史记录未能保存这次导出的版本。",
} satisfies Record<keyof typeof english, string>;
