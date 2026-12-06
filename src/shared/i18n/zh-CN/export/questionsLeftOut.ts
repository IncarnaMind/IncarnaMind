import type { messages as english } from "../../en/export/questionsLeftOut";

export const messages = {
  "export.questionsLeftOut.one": "有 1 个问题不会导出。",
  "export.questionsLeftOut.other": "有 {count} 个问题不会导出。",
} satisfies Record<keyof typeof english, string>;
