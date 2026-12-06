import type { messages as english } from "../../en/export/checkedBy";

export const messages = {
  "export.checkedBy": "由 {name} 核对 · {date}",
  "export.checkedBy.changed": "由 {name} 核对，核对后已改动 · {date}",
} satisfies Record<keyof typeof english, string>;
