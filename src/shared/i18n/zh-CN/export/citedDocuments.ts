import type { messages as english } from "../../en/export/citedDocuments";

export const messages = {
  "export.citedDocuments.one": "1 个文档",
  "export.citedDocuments.other": "{count} 个文档",
} satisfies Record<keyof typeof english, string>;
