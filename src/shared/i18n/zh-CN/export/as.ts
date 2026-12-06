import type { messages as english } from "../../en/export/as";

export const messages = {
  "export.as": "导出为{format}",
} satisfies Record<keyof typeof english, string>;
