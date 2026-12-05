import type { messages as english } from "../en/suggestion";

export const messages = {
  "suggestion.citation": "来自{document}，{location}：“{quote}”",
  "suggestion.citationNoLocation": "来自{document}：“{quote}”",
  "suggestion.key": "Tab",

  "suggestion.label": "建议：{text}。按 Tab 接受，按 Esc 忽略。",
  "suggestion.offer": "写作时根据文档建议带引用的下一句？",
  "suggestion.offer.notNow": "暂不",
  "suggestion.offer.on": "已开启建议：按 Tab 接受，按 Esc 忽略。可在设置中关闭。",
  "suggestion.offer.turnOn": "开启",
} satisfies Record<keyof typeof english, string>;
