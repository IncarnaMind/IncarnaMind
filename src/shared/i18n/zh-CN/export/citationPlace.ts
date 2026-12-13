import type { messages as english } from "../../en/export/citationPlace";

export const messages = {
  "export.citationPlace": "引用放在哪里？",
  "export.citationPlace.byStyle": "由引用格式决定",
  "export.citationPlace.count": "{citations}，来自 {documents}",
  "export.citationPlace.footnotes": "脚注",
  "export.citationPlace.hint": "脚注放在页面底部；列在文末则集中放在文档最后，正文里标 [1]。",
  "export.citationPlace.list": "列在文末",
} satisfies Record<keyof typeof english, string>;
