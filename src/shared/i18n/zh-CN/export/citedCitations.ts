import type { messages as english } from "../../en/export/citedCitations";

export const messages = {
  "export.citedCitations.one": "1 个引用",
  "export.citedCitations.other": "{count} 个引用",
} satisfies Record<keyof typeof english, string>;
