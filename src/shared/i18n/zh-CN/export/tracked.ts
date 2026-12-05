import type { messages as english } from "../../en/export/tracked";

export const messages = {
  "export.tracked": "{count} 处待确认修改，已作为修订",
  "export.tracked.one": "1 处待确认修改，已作为修订",
} satisfies Record<keyof typeof english, string>;
