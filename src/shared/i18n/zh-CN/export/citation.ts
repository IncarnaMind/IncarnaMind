import type { messages as english } from "../../en/export/citation";

export const messages = {
  "export.citation.accessed": "访问于 {date}",
  "export.citation.document": "{document}",
  "export.citation.location": "{document}，{location}",
  "export.citation.properties": "文件属性，{document}",
  "export.citation.separator": "，",
} satisfies Record<keyof typeof english, string>;
