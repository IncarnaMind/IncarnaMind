import type { messages as english } from "../en/suggestion";

export const messages = {
  "suggestion.citation": "来自{document}，{location}：“{quote}”",
  "suggestion.citationNoLocation": "来自{document}：“{quote}”",
  "suggestion.key": "Tab",

  "suggestion.label": "建议：{text}。按 Tab 接受，按 Esc 忽略。",
} satisfies Record<keyof typeof english, string>;
